import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { buildRelease } from '../ops/build-release.js';

const hubDir = path.join(import.meta.dirname, '..');
const installSh = path.join(hubDir, 'ops', 'install.sh');

const run = (cmd: string, args: string[]): { ok: boolean; out: string } => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};

/** install.sh needs OpenSSL 3 (ed25519 -rawin); macOS /usr/bin/openssl is LibreSSL. */
const findOpenssl3 = (): string | undefined => {
  for (const c of [
    process.env.OPENSSL,
    '/opt/homebrew/opt/openssl@3/bin/openssl',
    '/usr/local/opt/openssl@3/bin/openssl',
    'openssl',
  ]) {
    if (c === undefined || c === '') continue;
    const r = run(c, ['version']);
    if (r.ok && /^OpenSSL 3/.test(r.out)) return c;
  }
  return undefined;
};
const openssl = findOpenssl3();
const hasZstd = run('zstd', ['--version']).ok;
const hasDocker = run('docker', ['version', '--format', '{{.Server.Version}}']).ok;

let tmp: string;
let priv: KeyObject;
let pubPem: string;
let bundle: string;
let pubFile: string;

const w = (p: string, c: string, mode?: number): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c, mode === undefined ? {} : { mode });
};

const install = (root: string, extra: string[] = [], b = bundle) =>
  spawnSync(
    'bash',
    [installSh, b, '--no-systemd', '--no-users', '--root', root, '--pubkey', pubFile, ...extra],
    { encoding: 'utf8', env: { ...process.env, OPENSSL: openssl ?? 'openssl' } },
  );

/** Recursive listing with mode, size, mtime, link target; stable for equality. */
const listing = (root: string): string[] => {
  const out: string[] = [];
  const rec = (rel: string): void => {
    for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
      const r = rel === '' ? name : `${rel}/${name}`;
      const st = fs.lstatSync(path.join(root, r));
      const link = st.isSymbolicLink() ? fs.readlinkSync(path.join(root, r)) : '';
      out.push(`${r} ${(st.mode & 0o7777).toString(8)} ${st.size} ${st.mtimeMs} ${link}`);
      if (st.isDirectory()) rec(r);
    }
  };
  rec('');
  return out;
};

const mode = (p: string): string => (fs.lstatSync(p).mode & 0o7777).toString(8);

describe.skipIf(openssl === undefined || !hasZstd)('install.sh (portable, --root)', () => {
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-test-'));
    const kp = generateKeyPairSync('ed25519');
    priv = kp.privateKey;
    pubPem = kp.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    pubFile = path.join(tmp, 'test.pub');
    fs.writeFileSync(pubFile, pubPem);
    const i = path.join(tmp, 'in');
    w(path.join(i, 'app/src/main.js'), 'console.log("hub")');
    fs.cpSync(path.join(hubDir, 'ops', 'systemd'), path.join(i, 'app/ops/systemd'), {
      recursive: true,
    });
    w(path.join(i, 'node/bin/node'), '#!/bin/sh\necho fake', 0o755);
    w(path.join(i, 'till/index.html'), '<html></html>');
    w(path.join(i, 'dl/pos-print-helper-windows-x64.exe'), 'win');
    w(path.join(i, 'dl/pos-print-helper-linux-x64'), 'lin');
    w(path.join(i, 'dl/pos-print-helper.apk'), 'apk');
    const r = await buildRelease({
      version: '1.2.3',
      outDir: path.join(tmp, 'out'),
      inputs: {
        appDir: path.join(i, 'app'),
        nodeDir: path.join(i, 'node'),
        tillDistDir: path.join(i, 'till'),
        downloadsDir: path.join(i, 'dl'),
        migrationsDir: path.join(hubDir, 'src', 'db', 'migrations'),
        helpers: [
          { platform: 'windows', version: '0.3.0', file: 'pos-print-helper-windows-x64.exe' },
          { platform: 'linux', version: '0.3.0', file: 'pos-print-helper-linux-x64' },
          { platform: 'android', version: '0.3.0', file: 'pos-print-helper.apk' },
        ],
      },
      minHelperVersion: '0.2.0',
      nodeVersion: '22.11.0',
      signingKey: priv,
    });
    bundle = r.tarball;
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('creates the layout with the right modes', () => {
    const root = path.join(tmp, 'root1');
    const r = install(root);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('signature OK');
    expect(r.stdout).toContain('installed version 1.2.3');
    expect(r.stdout).toContain('commit=5');
    expect(fs.readlinkSync(path.join(root, 'opt/pos-hub/current'))).toBe('releases/1.2.3');
    for (const p of [
      'opt/pos-hub/releases/1.2.3/manifest.json',
      'opt/pos-hub/releases/1.2.3/bin/pos-hub',
      'opt/pos-hub/current/node/bin/node',
      'etc/pos-hub/hub.json',
      'etc/systemd/system/pos-hub.service',
      'etc/systemd/system/pos-hub-updater.timer',
      'etc/systemd/system/pos-hub-snapshot.service',
    ]) {
      expect(fs.existsSync(path.join(root, p)), p).toBe(true);
    }
    expect(mode(path.join(root, 'var/lib/pos-hub'))).toBe('700');
    for (const d of [
      'opt/pos-hub',
      'opt/pos-hub/releases',
      'opt/pos-hub/releases/1.2.3',
      'etc/pos-hub',
    ]) {
      expect(mode(path.join(root, d)), d).toBe('755');
    }
    expect(fs.readFileSync(path.join(root, 'etc/pos-hub/hub.json'), 'utf8').trim()).toBe('{}');
    expect(fs.readdirSync(path.join(root, 'opt/pos-hub')).sort()).toEqual(['current', 'releases']);
  });

  it('second run reports already installed and changes nothing', async () => {
    const root = path.join(tmp, 'root2');
    expect(install(root).status).toBe(0);
    const before = listing(root);
    await new Promise((res) => setTimeout(res, 30));
    const r = install(root);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('already installed');
    expect(listing(root)).toEqual(before);
  });

  it('never overwrites an existing hub.json', () => {
    const root = path.join(tmp, 'root3');
    w(path.join(root, 'etc/pos-hub/hub.json'), '{"releaseChannel":"beta"}\n');
    expect(install(root).status).toBe(0);
    expect(fs.readFileSync(path.join(root, 'etc/pos-hub/hub.json'), 'utf8')).toBe(
      '{"releaseChannel":"beta"}\n',
    );
  });

  it('refuses a tampered bundle and installs nothing', () => {
    const root = path.join(tmp, 'root4');
    const bad = path.join(tmp, 'bad.tar.zst');
    const b = fs.readFileSync(bundle);
    b[Math.floor(b.length / 2)] = (b[Math.floor(b.length / 2)] ?? 0) ^ 0xff;
    fs.writeFileSync(bad, b);
    fs.copyFileSync(`${bundle}.sig`, `${bad}.sig`);
    const r = install(root, [], bad);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('signature check FAILED');
    expect(fs.existsSync(root)).toBe(false);
  });

  it('refuses a bundle signed by another key', () => {
    const root = path.join(tmp, 'root5');
    const other = path.join(tmp, 'other.pub');
    fs.writeFileSync(
      other,
      generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
    );
    const r = spawnSync(
      'bash',
      [installSh, bundle, '--no-systemd', '--no-users', '--root', root, '--pubkey', other],
      { encoding: 'utf8', env: { ...process.env, OPENSSL: openssl ?? 'openssl' } },
    );
    expect(r.status).not.toBe(0);
    expect(fs.existsSync(root)).toBe(false);
  });

  it('a newer version moves current and keeps the old release', async () => {
    const root = path.join(tmp, 'root6');
    expect(install(root).status).toBe(0);
    const i = path.join(tmp, 'in');
    const r2 = await buildRelease({
      version: '1.2.4',
      outDir: path.join(tmp, 'out2'),
      inputs: {
        appDir: path.join(i, 'app'),
        nodeDir: path.join(i, 'node'),
        tillDistDir: path.join(i, 'till'),
        downloadsDir: path.join(i, 'dl'),
        migrationsDir: path.join(hubDir, 'src', 'db', 'migrations'),
        helpers: [
          { platform: 'windows', version: '0.3.0', file: 'pos-print-helper-windows-x64.exe' },
          { platform: 'linux', version: '0.3.0', file: 'pos-print-helper-linux-x64' },
          { platform: 'android', version: '0.3.0', file: 'pos-print-helper.apk' },
        ],
      },
      minHelperVersion: '0.2.0',
      nodeVersion: '22.11.0',
      signingKey: priv,
    });
    expect(install(root, [], r2.tarball).status).toBe(0);
    expect(fs.readlinkSync(path.join(root, 'opt/pos-hub/current'))).toBe('releases/1.2.4');
    expect(fs.existsSync(path.join(root, 'opt/pos-hub/releases/1.2.3/manifest.json'))).toBe(true);
  });

  it('fails clearly on a missing signature file', () => {
    const lone = path.join(tmp, 'lone.tar.zst');
    fs.copyFileSync(bundle, lone);
    const r = install(path.join(tmp, 'root7'), [], lone);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('signature not found');
  });
});

// Ownership (poshub:poshub) and useradd can only be checked as root in a real Linux box.
// There is no Docker on the dev Mac, so this block is SKIPPED there; it runs in CI / on a
// machine with Docker. It does a full run (with users, --no-systemd) in ubuntu:24.04.
describe.skipIf(!hasDocker || !hasZstd || openssl === undefined)(
  'install.sh in ubuntu:24.04 container (ownership, idempotence)',
  () => {
    it('installs as root, poshub owns /var/lib/pos-hub, rerun changes nothing', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-docker-'));
      try {
        const kp = generateKeyPairSync('ed25519');
        const i = path.join(dir, 'in');
        w(path.join(i, 'app/src/main.js'), 'x');
        w(path.join(i, 'node/bin/node'), '#!/bin/sh\n', 0o755);
        w(path.join(i, 'till/index.html'), '<html></html>');
        w(path.join(i, 'dl/pos-print-helper-windows-x64.exe'), 'w');
        w(path.join(i, 'dl/pos-print-helper-linux-x64'), 'l');
        w(path.join(i, 'dl/pos-print-helper.apk'), 'a');
        const r = await buildRelease({
          version: '1.0.0',
          outDir: path.join(dir, 'out'),
          inputs: {
            appDir: path.join(i, 'app'),
            nodeDir: path.join(i, 'node'),
            tillDistDir: path.join(i, 'till'),
            downloadsDir: path.join(i, 'dl'),
            migrationsDir: path.join(hubDir, 'src', 'db', 'migrations'),
            helpers: [
              { platform: 'windows', version: '0.3.0', file: 'pos-print-helper-windows-x64.exe' },
              { platform: 'linux', version: '0.3.0', file: 'pos-print-helper-linux-x64' },
              { platform: 'android', version: '0.3.0', file: 'pos-print-helper.apk' },
            ],
          },
          minHelperVersion: '0.2.0',
          nodeVersion: '22.11.0',
          signingKey: kp.privateKey,
        });
        fs.writeFileSync(
          path.join(dir, 'test.pub'),
          kp.publicKey.export({ type: 'spki', format: 'pem' }),
        );
        fs.copyFileSync(installSh, path.join(dir, 'install.sh'));
        fs.copyFileSync(r.tarball, path.join(dir, 'b.tar.zst'));
        fs.copyFileSync(r.sigFile, path.join(dir, 'b.tar.zst.sig'));
        const script = [
          'set -e',
          'apt-get update -qq && apt-get install -y -qq zstd openssl >/dev/null',
          'cd /work',
          'bash install.sh b.tar.zst --no-systemd --pubkey test.pub',
          'stat -c "%U:%G %a" /var/lib/pos-hub /opt/pos-hub /etc/pos-hub',
          'find /opt /var/lib/pos-hub /etc/pos-hub -printf "%p %m %u %T@\\n" | sort > /tmp/a',
          'bash install.sh b.tar.zst --no-systemd --pubkey test.pub | grep "already installed"',
          'find /opt /var/lib/pos-hub /etc/pos-hub -printf "%p %m %u %T@\\n" | sort > /tmp/b',
          'diff /tmp/a /tmp/b',
        ].join('\n');
        const out = execFileSync(
          'docker',
          ['run', '--rm', '-v', `${dir}:/work`, 'ubuntu:24.04', 'bash', '-c', script],
          { encoding: 'utf8' },
        );
        expect(out).toContain('poshub:poshub 700');
        expect(out).toContain('root:root 755');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }, 300_000);
  },
);
