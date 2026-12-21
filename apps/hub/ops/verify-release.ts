import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify as edVerify, type KeyObject } from 'node:crypto';

export class SignatureError extends Error {
  constructor(detail: string) {
    super(`release signature invalid: ${detail}`);
    this.name = 'SignatureError';
  }
}

export class ManifestError extends Error {
  constructor(detail: string) {
    super(`release manifest invalid: ${detail}`);
    this.name = 'ManifestError';
  }
}

export type HelperPlatform = 'windows' | 'linux' | 'android';
export const HELPER_PLATFORMS: readonly HelperPlatform[] = ['windows', 'linux', 'android'];

export interface ManifestHelper {
  platform: HelperPlatform;
  version: string;
  /** File name inside downloads/. */
  file: string;
  sha256: string;
}

export interface ReleaseManifest {
  version: string;
  nodeVersion: string;
  minHelperVersion: string;
  helpers: ManifestHelper[];
  /** Relative path -> sha256 of every regular file except manifest.json. */
  files: Record<string, string>;
  /** Relative path -> link target, for every symlink (pnpm node_modules). */
  symlinks: Record<string, string>;
}

export const sha256Buf = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
export const sha256File = (p: string): string => sha256Buf(fs.readFileSync(p));

/** Walk a tree without following symlinks. Paths are POSIX-relative to root. */
export const walkTree = (root: string): { files: string[]; symlinks: string[] } => {
  const files: string[] = [];
  const symlinks: string[] = [];
  const rec = (rel: string): void => {
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel === '' ? ent.name : `${rel}/${ent.name}`;
      if (ent.isSymbolicLink()) symlinks.push(r);
      else if (ent.isDirectory()) rec(r);
      else if (ent.isFile()) files.push(r);
      else throw new ManifestError(`unsupported file type: ${r}`);
    }
  };
  rec('');
  return { files: files.sort(), symlinks: symlinks.sort() };
};

const toKey = (k: KeyObject | string): KeyObject =>
  typeof k === 'string' ? createPublicKey(k) : k;

const unsafeEntry = (name: string): boolean => {
  const n = name.replace(/\\/g, '/');
  return n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..');
};

export interface VerifiedRelease {
  manifest: ReleaseManifest;
  /** Directory the bundle was unpacked into. */
  dir: string;
}

/**
 * Verify signature over sha256(tarball), unpack safely, then check the manifest
 * against the unpacked tree. `intoDir` (must be empty/nonexistent) overrides the temp dir.
 */
export const verifyRelease = async (
  tarball: string,
  sigFile: string,
  publicKey: KeyObject | string,
  intoDir?: string,
): Promise<VerifiedRelease> => {
  const bytes = fs.readFileSync(tarball);
  const digest = createHash('sha256').update(bytes).digest();
  let ok = false;
  try {
    const sig = Buffer.from(fs.readFileSync(sigFile, 'utf8').trim(), 'base64');
    ok = edVerify(null, digest, toKey(publicKey), sig);
  } catch (e) {
    throw new SignatureError((e as Error).message);
  }
  if (!ok) throw new SignatureError('ed25519 signature does not match tarball sha256');

  // List before extracting; reject absolute / traversal entries.
  let listing: string;
  try {
    listing = execFileSync('sh', ['-c', 'zstd -dc "$1" | tar -tf -', 'sh', tarball], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (e) {
    throw new ManifestError(`cannot list tarball: ${(e as Error).message}`);
  }
  for (const line of listing.split('\n')) {
    if (line !== '' && unsafeEntry(line)) throw new ManifestError(`unsafe tar entry: ${line}`);
  }

  const dir = intoDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'pos-hub-release-'));
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync('sh', ['-c', 'zstd -dc "$1" | tar -xf - -C "$2"', 'sh', tarball, dir]);
    const manifest = checkTree(dir);
    return { manifest, dir };
  } catch (e) {
    if (intoDir === undefined) fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
};

const isStr = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

const checkTree = (dir: string): ReleaseManifest => {
  const mp = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mp)) throw new ManifestError('manifest.json missing');
  let m: ReleaseManifest;
  try {
    m = JSON.parse(fs.readFileSync(mp, 'utf8')) as ReleaseManifest;
  } catch {
    throw new ManifestError('manifest.json is not valid JSON');
  }
  if (!isStr(m.version) || !isStr(m.nodeVersion) || !isStr(m.minHelperVersion)) {
    throw new ManifestError('version, nodeVersion and minHelperVersion are required');
  }
  if (!Array.isArray(m.helpers) || m.files === undefined || m.symlinks === undefined) {
    throw new ManifestError('helpers, files and symlinks are required');
  }

  const tree = walkTree(dir);
  const actualFiles = tree.files.filter((f) => f !== 'manifest.json');
  const listed = Object.keys(m.files).sort();
  for (const f of actualFiles) if (!(f in m.files)) throw new ManifestError(`unlisted file: ${f}`);
  for (const f of listed) {
    if (unsafeEntry(f)) throw new ManifestError(`unsafe manifest path: ${f}`);
    if (!actualFiles.includes(f)) throw new ManifestError(`listed file missing: ${f}`);
    if (sha256File(path.join(dir, f)) !== m.files[f])
      throw new ManifestError(`sha256 mismatch: ${f}`);
  }
  for (const l of tree.symlinks) {
    if (!(l in m.symlinks)) throw new ManifestError(`unlisted symlink: ${l}`);
    if (fs.readlinkSync(path.join(dir, l)) !== m.symlinks[l])
      throw new ManifestError(`symlink target mismatch: ${l}`);
  }
  for (const l of Object.keys(m.symlinks)) {
    if (!tree.symlinks.includes(l)) throw new ManifestError(`listed symlink missing: ${l}`);
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(l), m.symlinks[l] ?? ''),
    );
    if (path.isAbsolute(m.symlinks[l] ?? '') || resolved.startsWith('..')) {
      throw new ManifestError(`symlink escapes the bundle: ${l}`);
    }
  }

  for (const p of HELPER_PLATFORMS) {
    const h = m.helpers.find((x) => x.platform === p);
    if (!h) throw new ManifestError(`helper missing for platform ${p}`);
    const want = m.files[`downloads/${h.file}`];
    if (want === undefined) throw new ManifestError(`helper file not in bundle: ${h.file}`);
    if (want !== h.sha256)
      throw new ManifestError(`helper sha256 disagrees with file sha256: ${h.file}`);
  }
  for (const req of ['bin/pos-hub', 'bin/pos-hub-updater']) {
    if (!(req in m.files)) throw new ManifestError(`required file missing: ${req}`);
  }
  return m;
};
