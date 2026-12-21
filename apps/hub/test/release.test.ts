import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { buildRelease, type BuildReleaseOpts } from '../ops/build-release.js';
import { verifyRelease, SignatureError, ManifestError } from '../ops/verify-release.js';

let tmp: string;
let pub: KeyObject;
let priv: KeyObject;
let opts: BuildReleaseOpts;
const migrationsDir = path.join(import.meta.dirname, '..', 'src', 'db', 'migrations');
const env = { ...process.env, COPYFILE_DISABLE: '1' };

const w = (p: string, c: string, mode?: number): void => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c, mode === undefined ? {} : { mode });
};

const resignFile = (tarball: string, sigFile: string): void => {
  const digest = createHash('sha256').update(fs.readFileSync(tarball)).digest();
  fs.writeFileSync(sigFile, sign(null, digest, priv).toString('base64'));
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-test-'));
  ({ publicKey: pub, privateKey: priv } = generateKeyPairSync('ed25519'));
  const i = path.join(tmp, 'in');
  w(path.join(i, 'app/src/main.js'), 'console.log("hub")');
  w(path.join(i, 'app/node_modules/x/index.js'), 'module.exports=1');
  fs.symlinkSync('x/index.js', path.join(i, 'app/node_modules/link.js'));
  w(path.join(i, 'node/bin/node'), '#!/bin/sh\necho fake', 0o755);
  w(path.join(i, 'till/index.html'), '<html></html>');
  w(path.join(i, 'dl/pos-print-helper-windows-x64.exe'), 'win');
  w(path.join(i, 'dl/pos-print-helper-linux-x64'), 'lin');
  w(path.join(i, 'dl/pos-print-helper.apk'), 'apk');
  w(path.join(i, 'dl/install.sh'), '#!/bin/sh\n');
  opts = {
    version: '1.2.3',
    outDir: path.join(tmp, 'out'),
    inputs: {
      appDir: path.join(i, 'app'),
      nodeDir: path.join(i, 'node'),
      tillDistDir: path.join(i, 'till'),
      downloadsDir: path.join(i, 'dl'),
      migrationsDir,
      helpers: [
        { platform: 'windows', version: '0.3.0', file: 'pos-print-helper-windows-x64.exe' },
        { platform: 'linux', version: '0.3.0', file: 'pos-print-helper-linux-x64' },
        { platform: 'android', version: '0.3.0', file: 'pos-print-helper.apk' },
      ],
    },
    minHelperVersion: '0.2.0',
    nodeVersion: '22.11.0',
    signingKey: priv,
  };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('release bundle', () => {
  it('verifies a good bundle and lists all three helpers', async () => {
    const r = await buildRelease(opts);
    expect(path.basename(r.tarball)).toBe('pos-hub-1.2.3-linux-x64.tar.zst');
    const v = await verifyRelease(r.tarball, r.sigFile, pub);
    expect(v.manifest.version).toBe('1.2.3');
    expect(v.manifest.minHelperVersion).toBe('0.2.0');
    expect(v.manifest.helpers.map((h) => h.platform).sort()).toEqual([
      'android',
      'linux',
      'windows',
    ]);
    for (const h of v.manifest.helpers) {
      expect(h.sha256).toBe(v.manifest.files[`downloads/${h.file}`]);
    }
    for (const p of [
      'bin/pos-hub',
      'bin/pos-hub-updater',
      'node/bin/node',
      'till-dist/index.html',
      'migrations/001_init.sql',
      'app/src/db/migrations/001_init.sql',
      'systemd/pos-hub.service',
      'systemd/pos-hub-snapshot.timer',
      'app/src/main.js',
    ]) {
      expect(fs.existsSync(path.join(v.dir, p)), p).toBe(true);
    }
    expect(fs.statSync(path.join(v.dir, 'bin/pos-hub')).mode & 0o111).not.toBe(0);
    expect(fs.readFileSync(path.join(v.dir, 'bin/pos-hub'), 'utf8')).toContain('app/src/main.js');
    expect(fs.readlinkSync(path.join(v.dir, 'app/node_modules/link.js'))).toBe('x/index.js');
    fs.rmSync(v.dir, { recursive: true, force: true });
  });

  it('one flipped byte -> SignatureError', async () => {
    const r = await buildRelease(opts);
    const b = fs.readFileSync(r.tarball);
    const at = Math.floor(b.length / 2);
    b[at] = (b[at] ?? 0) ^ 0xff;
    fs.writeFileSync(r.tarball, b);
    await expect(verifyRelease(r.tarball, r.sigFile, pub)).rejects.toBeInstanceOf(SignatureError);
  });

  it('wrong public key -> SignatureError', async () => {
    const r = await buildRelease(opts);
    const other = generateKeyPairSync('ed25519').publicKey;
    await expect(verifyRelease(r.tarball, r.sigFile, other)).rejects.toBeInstanceOf(SignatureError);
  });

  const tamper = async (mutate: (dir: string) => void, name: string) => {
    const r = await buildRelease({ ...opts, outDir: path.join(tmp, name) });
    const stage = path.join(tmp, `${name}-stage`);
    fs.mkdirSync(stage);
    execFileSync('sh', ['-c', 'zstd -dc "$1" | tar -xf - -C "$2"', 'sh', r.tarball, stage]);
    mutate(stage);
    execFileSync('sh', ['-c', 'tar -cf - -C "$1" . | zstd -q -f -o "$2"', 'sh', stage, r.tarball], {
      env,
    });
    resignFile(r.tarball, r.sigFile);
    return r;
  };

  it('manifest sha mismatch (correctly signed) -> ManifestError', async () => {
    const r = await tamper((d) => fs.writeFileSync(path.join(d, 'app/src/main.js'), 'evil'), 'm1');
    await expect(verifyRelease(r.tarball, r.sigFile, pub)).rejects.toBeInstanceOf(ManifestError);
  });

  it('unlisted file -> ManifestError', async () => {
    const r = await tamper((d) => fs.writeFileSync(path.join(d, 'extra.txt'), 'x'), 'm2');
    await expect(verifyRelease(r.tarball, r.sigFile, pub)).rejects.toBeInstanceOf(ManifestError);
  });

  it('missing helper in manifest -> ManifestError', async () => {
    const r = await tamper((d) => {
      const mp = path.join(d, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(mp, 'utf8')) as { helpers: { platform: string }[] };
      m.helpers = m.helpers.filter((h) => h.platform !== 'android');
      fs.writeFileSync(mp, JSON.stringify(m));
    }, 'm3');
    await expect(verifyRelease(r.tarball, r.sigFile, pub)).rejects.toBeInstanceOf(ManifestError);
  });

  it('rejects ".." tar entries before extracting', async () => {
    const r = await buildRelease({ ...opts, outDir: path.join(tmp, 'm4') });
    const evil = path.join(tmp, 'evil');
    fs.mkdirSync(path.join(evil, 'a'), { recursive: true });
    fs.writeFileSync(path.join(evil, 'f'), 'x');
    execFileSync(
      'sh',
      [
        '-c',
        'cd "$1" && tar -cf - ../f | zstd -q -f -o "$2"',
        'sh',
        path.join(evil, 'a'),
        r.tarball,
      ],
      { env },
    );
    resignFile(r.tarball, r.sigFile);
    await expect(verifyRelease(r.tarball, r.sigFile, pub)).rejects.toBeInstanceOf(ManifestError);
    expect(fs.existsSync(path.join(evil, 'f'))).toBe(true);
  });
});
