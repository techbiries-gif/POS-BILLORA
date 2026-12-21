// Single-file print helper build (Node SEA). See docs/plans/2026-12-05-r1-print-helper.md Task 6.
//   pnpm --filter @pos-base/print-helper build:sea --target linux-x64 [--hub-domain hub.example.com]
// `--manifest-only` re-hashes already built binaries (used after signing the Windows exe).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const PLACEHOLDER_HUB_DOMAIN = 'example.invalid';
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

export type TargetId = 'win-x64' | 'linux-x64' | 'darwin-arm64' | 'darwin-x64';
export type ReleasePlatform = 'windows-x64' | 'linux-x64';

export interface TargetInfo {
  id: TargetId;
  /** Release platform name; undefined for dev-only targets (not in the manifest). */
  platform: ReleasePlatform | undefined;
  /** Official Node distribution suffix, e.g. linux-x64. */
  nodeDist: string;
  archive: 'tar.xz' | 'tar.gz' | 'zip';
  /** Path of the node executable inside the archive's top directory. */
  nodeBin: string;
  outFile: string;
}

export const TARGETS: Record<TargetId, TargetInfo> = {
  'win-x64': {
    id: 'win-x64',
    platform: 'windows-x64',
    nodeDist: 'win-x64',
    archive: 'zip',
    nodeBin: 'node.exe',
    outFile: 'pos-print-helper-windows-x64.exe',
  },
  'linux-x64': {
    id: 'linux-x64',
    platform: 'linux-x64',
    nodeDist: 'linux-x64',
    archive: 'tar.xz',
    nodeBin: 'bin/node',
    outFile: 'pos-print-helper-linux-x64',
  },
  'darwin-arm64': {
    id: 'darwin-arm64',
    platform: undefined,
    nodeDist: 'darwin-arm64',
    archive: 'tar.gz',
    nodeBin: 'bin/node',
    outFile: 'pos-print-helper-darwin-arm64',
  },
  'darwin-x64': {
    id: 'darwin-x64',
    platform: undefined,
    nodeDist: 'darwin-x64',
    archive: 'tar.gz',
    nodeBin: 'bin/node',
    outFile: 'pos-print-helper-darwin-x64',
  },
};

export interface BuildArgs {
  targets: TargetId[];
  hubDomain: string;
  hubDomainIsPlaceholder: boolean;
  manifestOnly: boolean;
}

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv): BuildArgs {
  const targets: TargetId[] = [];
  let hubDomain = '';
  let manifestOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const eq = a.indexOf('=');
    const key = eq >= 0 ? a.slice(0, eq) : a;
    const val = (): string => {
      if (eq >= 0) return a.slice(eq + 1);
      const v = argv[++i];
      if (v === undefined) throw new Error(`${key} needs a value`);
      return v;
    };
    if (key === '--target') {
      const t = val();
      if (!(t in TARGETS)) {
        throw new Error(
          `unknown target "${t}"; expected one of ${Object.keys(TARGETS).join(', ')}`,
        );
      }
      targets.push(t as TargetId);
    } else if (key === '--hub-domain') {
      hubDomain = val();
    } else if (key === '--manifest-only') {
      manifestOnly = true;
    } else if (key === '--') {
      continue;
    } else {
      throw new Error(`unknown argument "${a}"`);
    }
  }
  if (targets.length === 0) throw new Error('at least one --target is required');
  const resolved = hubDomain || env['POS_HUB_DOMAIN'] || PLACEHOLDER_HUB_DOMAIN;
  return {
    targets: [...new Set(targets)],
    hubDomain: resolved,
    hubDomainIsPlaceholder: resolved === PLACEHOLDER_HUB_DOMAIN,
    manifestOnly,
  };
}

export interface ManifestFile {
  platform: string;
  file: string;
  sha256: string;
  size: number;
}
export interface Manifest {
  version: string;
  hubDomain: string;
  nodeVersion: string;
  files: ManifestFile[];
}

/** Add or replace one platform entry. Entries for other platforms (e.g. the APK) are kept. */
export function mergeManifest(
  existing: Manifest | undefined,
  meta: { version: string; hubDomain: string; nodeVersion: string },
  entry: ManifestFile,
): Manifest {
  const kept = (existing?.files ?? []).filter((f) => f.platform !== entry.platform);
  return { ...meta, files: [...kept, entry].sort((a, b) => a.platform.localeCompare(b.platform)) };
}

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Find the sha256 for `name` in a SHASUMS256.txt body. */
export function findShasum(shasums: string, name: string): string | undefined {
  for (const line of shasums.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2] === name) return m[1];
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const buildDir = path.join(distDir, '.build');
const cacheDir = path.join(root, '.cache', 'node');

function run(cmd: string, args: string[]): void {
  execFileSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
  });
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Official Node binary of exactly `process.version` for the target, checksum-verified, cached. */
async function ensureNodeBinary(t: TargetInfo): Promise<string> {
  const ver = process.version;
  const dirName = `node-${ver}-${t.nodeDist}`;
  const archiveName = `${dirName}.${t.archive}`;
  const outDir = path.join(cacheDir, ver, t.nodeDist);
  const bin = path.join(outDir, dirName, t.nodeBin);
  if (existsSync(bin)) return bin;
  mkdirSync(outDir, { recursive: true });
  const base = `https://nodejs.org/dist/${ver}`;
  console.log(`downloading ${base}/${archiveName}`);
  const [shasums, data] = await Promise.all([
    download(`${base}/SHASUMS256.txt`),
    download(`${base}/${archiveName}`),
  ]);
  const expected = findShasum(shasums.toString('utf8'), archiveName);
  if (!expected) throw new Error(`${archiveName} not listed in SHASUMS256.txt`);
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== expected) throw new Error(`checksum mismatch for ${archiveName}`);
  const archive = path.join(outDir, archiveName);
  writeFileSync(archive, data);
  // bsdtar (macOS, Windows) extracts zip; GNU tar does not, so use unzip on Linux.
  if (t.archive === 'zip' && process.platform === 'linux') {
    run('unzip', ['-q', '-o', archive, '-d', outDir]);
  } else {
    run('tar', ['-xf', archive, '-C', outDir]);
  }
  if (!existsSync(bin)) throw new Error(`${t.nodeBin} not found after extracting ${archiveName}`);
  return bin;
}

async function bundle(hubDomain: string): Promise<void> {
  mkdirSync(buildDir, { recursive: true });
  const outfile = path.join(buildDir, 'bundle.cjs');
  await build({
    entryPoints: [path.join(root, 'src', 'cli.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    define: { __POS_HUB_DOMAIN__: JSON.stringify(hubDomain) },
    logLevel: 'warning',
  });
  if (readFileSync(outfile, 'utf8').includes('import.meta')) {
    throw new Error('bundle still contains import.meta');
  }
}

function postject(binary: string, blob: string, mac: boolean): void {
  const args = [binary, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', SENTINEL_FUSE];
  if (mac) args.push('--macho-segment-name', 'NODE_SEA');
  run(process.execPath, [path.join(root, 'node_modules', 'postject', 'dist', 'cli.js'), ...args]);
}

async function buildTarget(t: TargetInfo, args: BuildArgs, version: string): Promise<void> {
  const nodeBin = await ensureNodeBinary(t);
  mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, t.outFile);
  rmSync(outPath, { force: true });
  copyFileSync(nodeBin, outPath);
  chmodSync(outPath, 0o755);
  const mac = t.id.startsWith('darwin');
  if (mac) run('codesign', ['--remove-signature', outPath]);
  if (t.id === 'linux-x64') {
    // The official Linux binary ships with debug info (~125 MB); stripping it keeps us under 120 MB.
    if (process.platform === 'linux') run('strip', ['--strip-debug', outPath]);
    else
      console.warn('warning: cannot strip a Linux binary on this OS; it will be larger (~125 MB)');
  }
  postject(outPath, path.join(buildDir, 'sea-prep.blob'), mac);
  if (mac) run('codesign', ['--sign', '-', outPath]);
  console.log(
    `built ${path.relative(root, outPath)} (${(statSync(outPath).size / 1e6).toFixed(1)} MB)`,
  );
  if (t.platform === undefined) {
    console.log('dev-only target: not added to dist/manifest.json');
    return;
  }
  writeManifestEntry(t, args, version);
}

function writeManifestEntry(t: TargetInfo, args: BuildArgs, version: string): void {
  if (t.platform === undefined) return;
  const file = path.join(distDir, t.outFile);
  const manifestPath = path.join(distDir, 'manifest.json');
  const existing = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest)
    : undefined;
  const merged = mergeManifest(
    existing,
    { version, hubDomain: args.hubDomain, nodeVersion: process.version },
    { platform: t.platform, file: t.outFile, sha256: sha256File(file), size: statSync(file).size },
  );
  writeFileSync(manifestPath, JSON.stringify(merged, null, 2) + '\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), process.env);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
  };
  if (args.hubDomainIsPlaceholder) {
    console.warn(
      `\n!!! WARNING: no hub domain given (--hub-domain / POS_HUB_DOMAIN); baking placeholder "${PLACEHOLDER_HUB_DOMAIN}". ` +
        'This binary will not accept any real hub origin. !!!\n',
    );
  }
  if (args.manifestOnly) {
    for (const id of args.targets) writeManifestEntry(TARGETS[id], args, pkg.version);
    return;
  }
  await bundle(args.hubDomain);
  run(process.execPath, ['--experimental-sea-config', path.join('build', 'sea-config.json')]);
  for (const id of args.targets) await buildTarget(TARGETS[id], args, pkg.version);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
