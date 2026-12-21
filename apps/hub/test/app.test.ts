import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startHub } from '../src/app.js';
import type { RunningHub } from '../src/app.js';
import type { HubConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import { FakeCloud } from '../test-support/fake-cloud.js';

let dir: string;
let hub: RunningHub | undefined;
const log = createLogger({ level: 'silent' });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-app-'));
});
afterEach(async () => {
  await hub?.stop();
  hub = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

const config = (hostname?: string): HubConfig => ({
  dataDir: path.join(dir, 'data'),
  httpsPort: 0,
  httpPort: 0,
  tillDistDir: path.join(dir, 'dist'),
  downloadsDir: path.join(dir, 'dl'),
  updateWindow: { start: '02:00', end: '05:00' },
  releaseChannel: 'stable',
  ...(hostname ? { hub: { hubId: 'hub-1', storeId: 's', businessId: 'b', hostname } } : {}),
});

describe('startHub', () => {
  it('unclaimed hub serves /healthz and /hub over plain HTTP, then stops cleanly', async () => {
    hub = await startHub(config(), { log, cloud: null, clockSynced: async () => true });
    expect(hub.mode).toBe('http');
    const base = `http://127.0.0.1:${hub.httpPort}`;
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const page = await (await fetch(`${base}/hub`)).text();
    expect(page).toContain('not claimed');
    expect((await fetch(`${base}/readyz`)).status).toBe(200);
    expect((await fetch(`${base}/v1/unknown`)).status).toBe(404);
  });

  it('claimed hub with no obtainable cert serves HTTP and retries the cert', async () => {
    const cloud = new FakeCloud();
    cloud.setOnline(false);
    let obtained = 0;
    hub = await startHub(config('hub.example.test'), {
      log,
      cloud,
      clockSynced: async () => true,
      acme: {
        issue: async () => {
          throw new Error('no acme in tests');
        },
      },
      certRetryBaseMs: 5,
      certRetryMaxMs: 10,
      onCertObtained: () => {
        obtained++;
      },
    });
    expect(hub.mode).toBe('http');
    expect((await fetch(`http://127.0.0.1:${hub.httpPort}/hub`)).status).toBe(200);
    expect(obtained).toBe(0);
  });

  it('claimed hub with a valid on-disk cert serves HTTPS and a redirect on the HTTP port', async () => {
    const tls = path.join(dir, 'data', 'tls');
    fs.mkdirSync(tls, { recursive: true });
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '90',
        '-subj',
        '/CN=hub.example.test',
        '-addext',
        'subjectAltName=DNS:hub.example.test',
        '-keyout',
        path.join(tls, 'hub.key'),
        '-out',
        path.join(tls, 'hub.crt'),
      ],
      { stdio: 'ignore' },
    );
    hub = await startHub(config('hub.example.test'), {
      log,
      cloud: new FakeCloud(),
      clockSynced: async () => true,
    });
    expect(hub.mode).toBe('https');
    const res = await fetch(`http://127.0.0.1:${hub.httpPort}/hub`, { redirect: 'manual' });
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://hub.example.test/hub');
    const status = await hub.server.inject({ url: '/v1/status' });
    expect((status.json() as { certNotAfter: string | null }).certNotAfter).not.toBeNull();
  });
});
