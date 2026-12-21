import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReleaseManifest } from '../src/release/manifest.js';
import { HelperInfoSchema } from '../contract/index.js';
import { registerHelperRoute } from '../src/api/routes/helper.js';
import { registerTillStatic } from '../src/static/serve-till.js';

let tmp: string;
let app: FastifyInstance;
let manifest: ReleaseManifest;

const sha256Buf = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-helper-'));
  const dist = path.join(tmp, 'dist');
  const dl = path.join(tmp, 'downloads');
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(dl);

  // Create three helper files
  const windowsFile = Buffer.from('windows-helper-binary');
  const linuxFile = Buffer.from('linux-helper-binary');
  const androidFile = Buffer.from('android-helper.apk');

  fs.writeFileSync(path.join(dl, 'pos-helper-windows.exe'), windowsFile);
  fs.writeFileSync(path.join(dl, 'pos-helper-linux'), linuxFile);
  fs.writeFileSync(path.join(dl, 'pos-helper-android.apk'), androidFile);

  manifest = {
    version: '1.0.0',
    nodeVersion: '22.0.0',
    minHelperVersion: '1.0.0',
    helpers: [
      {
        platform: 'windows',
        version: '1.0.0',
        file: 'pos-helper-windows.exe',
        sha256: sha256Buf(windowsFile),
      },
      {
        platform: 'linux',
        version: '1.0.0',
        file: 'pos-helper-linux',
        sha256: sha256Buf(linuxFile),
      },
      {
        platform: 'android',
        version: '1.0.0',
        file: 'pos-helper-android.apk',
        sha256: sha256Buf(androidFile),
      },
    ],
    files: {
      'bin/pos-hub': 'hash1',
      'bin/pos-hub-updater': 'hash2',
      'downloads/pos-helper-windows.exe': sha256Buf(windowsFile),
      'downloads/pos-helper-linux': sha256Buf(linuxFile),
      'downloads/pos-helper-android.apk': sha256Buf(androidFile),
    },
    symlinks: {},
  };

  app = fastify({ logger: false });
  registerHelperRoute(app, { getManifest: () => manifest });
  registerTillStatic(app, dist, dl);
  await app.ready();
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true });
});

describe('helper route', () => {
  it('GET /v1/helper returns HelperInfo with three platforms', async () => {
    const r = await app.inject({ url: '/v1/helper' });
    expect(r.statusCode).toBe(200);
    const body = HelperInfoSchema.parse(r.json());
    expect(body).toHaveProperty('minVersion');
    expect(body).toHaveProperty('downloads');
    expect(body.minVersion).toBe('1.0.0');
    expect(body.downloads).toHaveLength(3);

    const platforms = body.downloads.map((d) => d.platform).sort();
    expect(platforms).toEqual(['android', 'linux', 'windows']);

    for (const download of body.downloads) {
      expect(download).toHaveProperty('platform');
      expect(download).toHaveProperty('version');
      expect(download).toHaveProperty('url');
      expect(download).toHaveProperty('sha256');
      expect(download.url).toMatch(/^\/downloads\//);
      expect(download.sha256).toMatch(/^[0-9a-f]{64}$/i);
    }
  });

  it('helper sha256 matches the files', async () => {
    const r = await app.inject({ url: '/v1/helper' });
    const body = HelperInfoSchema.parse(r.json());

    // Verify sha256 for each platform
    const windowsHelper = body.downloads.find((d) => d.platform === 'windows');
    expect(windowsHelper?.sha256).toBe(sha256Buf(Buffer.from('windows-helper-binary')));

    const linuxHelper = body.downloads.find((d) => d.platform === 'linux');
    expect(linuxHelper?.sha256).toBe(sha256Buf(Buffer.from('linux-helper-binary')));

    const androidHelper = body.downloads.find((d) => d.platform === 'android');
    expect(androidHelper?.sha256).toBe(sha256Buf(Buffer.from('android-helper.apk')));
  });

  it('GET /downloads/<file> returns the file with no-cache header', async () => {
    const r = await app.inject({ url: '/downloads/pos-helper-windows.exe' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-cache');
    expect(r.body).toBe('windows-helper-binary');
  });

  it('GET /downloads/unknown returns 404', async () => {
    const r = await app.inject({ url: '/downloads/unknown-file.exe' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
  });

  it('GET /downloads/../secrets returns 404', async () => {
    // Create a secret file outside downloads
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');

    const r = await app.inject({ url: '/downloads/../secret.txt' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
    expect(r.body).not.toContain('secret');
  });

  it('GET /downloads/%2e%2e/secrets returns 404 (URL encoded)', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');

    const r = await app.inject({ url: '/downloads/%2e%2e/secret.txt' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
    expect(r.body).not.toContain('secret');
  });

  it('without manifest returns default HelperInfo', async () => {
    const app2 = fastify({ logger: false });
    registerHelperRoute(app2, { getManifest: () => null });
    await app2.ready();

    const r = await app2.inject({ url: '/v1/helper' });
    expect(r.statusCode).toBe(200);
    const body = HelperInfoSchema.parse(r.json());
    expect(body.minVersion).toBe('0.0.0');
    expect(body.downloads).toEqual([]);

    await app2.close();
  });
});
