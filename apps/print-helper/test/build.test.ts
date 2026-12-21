import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  TARGETS,
  findShasum,
  mergeManifest,
  parseArgs,
  sha256File,
  type Manifest,
  type TargetId,
} from '../build/build-sea.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('build helpers', () => {
  it('parses targets and the hub domain, flag over env over placeholder', () => {
    const a = parseArgs(
      ['--target', 'linux-x64', '--target=win-x64', '--hub-domain', 'hub.acme.ph'],
      {
        POS_HUB_DOMAIN: 'env.example',
      },
    );
    expect(a.targets).toEqual(['linux-x64', 'win-x64']);
    expect(a.hubDomain).toBe('hub.acme.ph');
    expect(a.hubDomainIsPlaceholder).toBe(false);
    expect(parseArgs(['--target', 'linux-x64'], { POS_HUB_DOMAIN: 'env.example' }).hubDomain).toBe(
      'env.example',
    );
    const p = parseArgs(['--target', 'linux-x64'], {});
    expect(p.hubDomain).toBe('example.invalid');
    expect(p.hubDomainIsPlaceholder).toBe(true);
  });

  it('rejects unknown targets, unknown flags and a missing target', () => {
    expect(() => parseArgs(['--target', 'beos'], {})).toThrow(/unknown target/);
    expect(() => parseArgs(['--target'], {})).toThrow(/needs a value/);
    expect(() => parseArgs(['--frob'], {})).toThrow(/unknown argument/);
    expect(() => parseArgs([], {})).toThrow(/at least one --target/);
  });

  it('release targets have platforms, dev targets do not', () => {
    expect(TARGETS['win-x64'].platform).toBe('windows-x64');
    expect(TARGETS['linux-x64'].platform).toBe('linux-x64');
    expect(TARGETS['darwin-arm64'].platform).toBeUndefined();
  });

  it('merges manifest entries per platform and keeps unrelated ones', () => {
    const meta = { version: '0.1.0', hubDomain: 'h.test', nodeVersion: 'v22.0.0' };
    const apk = { platform: 'android', file: 'helper.apk', sha256: 'c', size: 3 };
    const lin = { platform: 'linux-x64', file: 'l', sha256: 'a', size: 1 };
    const m1 = mergeManifest(undefined, meta, lin);
    expect(m1.files).toEqual([lin]);
    const m2 = mergeManifest(mergeManifest(m1, meta, apk), meta, { ...lin, sha256: 'b' });
    expect(m2.files.map((f) => [f.platform, f.sha256])).toEqual([
      ['android', 'c'],
      ['linux-x64', 'b'],
    ]);
  });

  it('computes sha256 of a file and finds a name in SHASUMS256.txt', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sha-'));
    try {
      const f = path.join(dir, 'x');
      writeFileSync(f, 'abc');
      expect(sha256File(f)).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
      const sums = `${'a'.repeat(64)}  node-v1-linux-x64.tar.xz\n${'b'.repeat(64)}  node-v1-win-x64.zip\n`;
      expect(findShasum(sums, 'node-v1-win-x64.zip')).toBe('b'.repeat(64));
      expect(findShasum(sums, 'nope')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function hostTarget(): TargetId {
  if (process.platform === 'win32') return 'win-x64';
  if (process.platform === 'linux') return 'linux-x64';
  return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

async function waitForHello(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`binary exited early (${child.exitCode})`);
    try {
      const res = await fetch(`${url}/v1/hello`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('binary never answered /v1/hello');
}

// Real build: opt in with PRINT_HELPER_BUILD_TEST=1 (CI does; it downloads Node and takes a while).
describe.skipIf(process.env['PRINT_HELPER_BUILD_TEST'] !== '1')('single-file binary (SEA)', () => {
  const target = hostTarget();
  const info = TARGETS[target];
  const binary = path.join(root, 'dist', info.outFile);
  let child: ChildProcess | undefined;
  let dataDir = '';

  afterAll(() => {
    child?.kill();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('builds, stays under 120 MB, and matches the manifest', { timeout: 600_000 }, () => {
    const r = spawnSync(
      process.execPath,
      [
        path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        'build/build-sea.ts',
        '--target',
        target,
        '--hub-domain',
        'test.local',
      ],
      { cwd: root, stdio: 'inherit' },
    );
    expect(r.status).toBe(0);
    expect(statSync(binary).size).toBeLessThan(120 * 1024 * 1024);
    if (info.platform !== undefined) {
      const manifest = JSON.parse(
        readFileSync(path.join(root, 'dist', 'manifest.json'), 'utf8'),
      ) as Manifest;
      const entry = manifest.files.find((f) => f.platform === info.platform);
      expect(entry?.file).toBe(info.outFile);
      expect(entry?.sha256).toBe(sha256File(binary));
      expect(entry?.size).toBe(statSync(binary).size);
      expect(manifest.hubDomain).toBe('test.local');
    }
  });

  it('passes the conformance suite as a running binary', { timeout: 300_000 }, async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'ph-bin-'));
    const port = await freePort();
    child = spawn(binary, [], {
      env: {
        ...process.env,
        POS_HELPER_HUB_DOMAIN: 'test.local',
        POS_HELPER_PORT: String(port),
        POS_HELPER_DATA_DIR: dataDir,
      },
      stdio: 'ignore',
    });
    const url = `http://127.0.0.1:${port}`;
    await waitForHello(url, child);
    const r = spawnSync(
      process.execPath,
      [
        path.join(root, 'node_modules', 'vitest', 'vitest.mjs'),
        'run',
        '--config',
        'conformance/vitest.config.ts',
      ],
      {
        cwd: root,
        stdio: 'inherit',
        env: {
          ...process.env,
          HELPER_URL: url,
          HELPER_HUB_ORIGIN: 'https://h-conf1.hub.test.local',
        },
      },
    );
    expect(r.status).toBe(0);
  });
});
