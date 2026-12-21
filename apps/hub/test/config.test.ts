import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, saveHubSection } from '../src/config.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-config-'));
  file = path.join(dir, 'hub.json');
});

const write = (o: unknown): void => {
  fs.writeFileSync(file, typeof o === 'string' ? o : JSON.stringify(o));
};

describe('loadConfig', () => {
  it('applies defaults when file absent', () => {
    const c = loadConfig({}, file);
    expect(c).toEqual({
      dataDir: '/var/lib/pos-hub',
      httpsPort: 443,
      httpPort: 80,
      tillDistDir: '/opt/pos-hub/current/till-dist',
      downloadsDir: '/opt/pos-hub/current/downloads',
      updateWindow: { start: '02:00', end: '05:00' },
      releaseChannel: 'stable',
    });
  });

  it('file overrides defaults, env overrides file', () => {
    write({ dataDir: '/from/file', httpPort: 8081, releaseChannel: 'beta' });
    const c = loadConfig({ POS_HUB_DATA_DIR: '/from/env' }, file);
    expect(c.dataDir).toBe('/from/env');
    expect(c.httpPort).toBe(8081);
    expect(c.releaseChannel).toBe('beta');
  });

  it('env overrides ports, dirs and channel', () => {
    const c = loadConfig(
      {
        POS_HUB_HTTPS_PORT: '8443',
        POS_HUB_HTTP_PORT: '8080',
        POS_HUB_TILL_DIST: '/t',
        POS_HUB_DOWNLOADS_DIR: '/d',
        POS_HUB_RELEASE_CHANNEL: 'edge',
      },
      file,
    );
    expect([c.httpsPort, c.httpPort, c.tillDistDir, c.downloadsDir, c.releaseChannel]).toEqual([
      8443,
      8080,
      '/t',
      '/d',
      'edge',
    ]);
  });

  it('invalid port throws ConfigError naming the field', () => {
    write({ httpsPort: 70000 });
    let err: unknown;
    try {
      loadConfig({}, file);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('httpsPort');
    expect((err as Error).message).toContain('httpsPort');
  });

  it('invalid env port names the field', () => {
    expect(() => loadConfig({ POS_HUB_HTTP_PORT: 'abc' }, file)).toThrow(/httpPort/);
    expect(() => loadConfig({ POS_HUB_HTTP_PORT: '0' }, file)).toThrow(/httpPort/);
  });

  it('invalid JSON names the file', () => {
    write('{nope');
    expect(() => loadConfig({}, file)).toThrow(file);
  });

  it('rejects unknown keys and names them', () => {
    write({ bogus: 1 });
    expect(() => loadConfig({}, file)).toThrow(/bogus/);
  });

  it('validates HH:MM update window', () => {
    write({ updateWindow: { start: '25:00', end: '05:00' } });
    expect(() => loadConfig({}, file)).toThrow(/updateWindow\.start/);
  });

  it('validates hub section', () => {
    write({ hub: { hubId: 'h1', storeId: 's', businessId: 'b', hostname: 'not a host' } });
    expect(() => loadConfig({}, file)).toThrow(/hub\.hostname/);
  });
});

describe('saveHubSection', () => {
  const hub = {
    hubId: 'h-abc123',
    storeId: 's1',
    businessId: 'b1',
    hostname: 'h-abc123.hub.example.ph',
  };

  it('creates the file and keeps other keys, leaving no temp files', () => {
    saveHubSection(file, hub);
    expect(loadConfig({}, file).hub).toEqual(hub);
    write({ httpPort: 8081 });
    saveHubSection(file, hub);
    const c = loadConfig({}, file);
    expect(c.httpPort).toBe(8081);
    expect(c.hub).toEqual(hub);
    expect(fs.readdirSync(dir)).toEqual(['hub.json']);
  });
});
