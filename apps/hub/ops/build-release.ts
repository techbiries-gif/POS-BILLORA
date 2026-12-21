/**
 * Release bundle builder: pos-hub-<version>-linux-x64.tar.zst + detached .sig.
 *
 * CI steps (ubuntu-24.04; documented here, no CI files live in the repo yet):
 *  1. Check out; `corepack pnpm install --frozen-lockfile`.
 *  2. Build till PWA (`apps/till`) -> till-dist; build print helper artifacts
 *     (`apps/print-helper`) -> downloads/ containing pos-print-helper-windows-x64.exe,
 *     pos-print-helper-linux-x64, pos-print-helper.apk and the install scripts.
 *  3. Hub app: `tsc` compile apps/hub (rootDir apps/hub, so output has src/ and ops/)
 *     into $RUNNER_TEMP/app, then `corepack pnpm --filter @pos-base/hub deploy --prod`
 *     to get prod node_modules; install on the Ubuntu runner with Node 22 so
 *     better-sqlite3 is built for the linux-x64 Node 22 ABI. Entry points must end up at
 *     app/src/main.js and app/ops/updater/updater.js.
 *  4. Node: download node-v22.x.y-linux-x64.tar.xz from nodejs.org, check it against the
 *     release's SHASUMS256.txt, unpack to $RUNNER_TEMP/node (contains bin/node).
 *  5. Run (private key only from CI secrets):
 *       POS_RELEASE_SIGNING_KEY="$SECRET_PEM" tsx ops/build-release.ts \
 *         --version 1.4.0 --out dist --app $RUNNER_TEMP/app --node $RUNNER_TEMP/node \
 *         --till apps/till/dist --downloads apps/print-helper/dist/downloads \
 *         --migrations apps/hub/src/db/migrations --node-version 22.11.0 \
 *         --min-helper-version 0.2.0 --helper-version 0.3.0
 *  6. Upload tarball + .sig as release assets.
 * The matching public key is compiled into the updater (ops/release-key.ts).
 *
 * The compiled hub resolves its SQL via a `migrations/` dir next to src/db/open.js
 * (tsc does not copy .sql), so the builder also places the migrations at
 * app/src/db/migrations in addition to the top-level migrations/.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  HELPER_PLATFORMS,
  ManifestError,
  sha256File,
  walkTree,
  type HelperPlatform,
  type ReleaseManifest,
} from './verify-release.js';

const DEFAULT_SYSTEMD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'systemd');

export interface BuildReleaseOpts {
  version: string;
  outDir: string;
  inputs: {
    appDir: string;
    nodeDir: string;
    tillDistDir: string;
    downloadsDir: string;
    migrationsDir: string;
    /** systemd unit files; defaults to apps/hub/ops/systemd next to this script. */
    systemdDir?: string;
    helpers: Array<{ platform: HelperPlatform; version: string; file: string }>;
  };
  minHelperVersion: string;
  nodeVersion: string;
  signingKey: KeyObject | string;
}

export interface BuildReleaseResult {
  tarball: string;
  sigFile: string;
  manifest: ReleaseManifest;
}

const HUB_LAUNCHER = `#!/bin/sh
exec "$(dirname "$0")/../node/bin/node" "$(dirname "$0")/../app/src/main.js" "$@"
`;
const UPDATER_LAUNCHER = `#!/bin/sh
exec "$(dirname "$0")/../node/bin/node" "$(dirname "$0")/../app/ops/updater/updater.js" "$@"
`;

const copyTree = (from: string, to: string): void => {
  if (!fs.statSync(from).isDirectory()) throw new Error(`input is not a directory: ${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
};

export const buildRelease = (opts: BuildReleaseOpts): Promise<BuildReleaseResult> => {
  const { inputs } = opts;
  const have = new Set(inputs.helpers.map((h) => h.platform));
  for (const p of HELPER_PLATFORMS)
    if (!have.has(p)) throw new ManifestError(`helper missing for platform ${p}`);
  for (const h of inputs.helpers) {
    if (!fs.existsSync(path.join(inputs.downloadsDir, h.file))) {
      throw new ManifestError(`helper file not found in downloads: ${h.file}`);
    }
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(opts.outDir, '.stage-'));
  try {
    copyTree(inputs.appDir, path.join(stage, 'app'));
    copyTree(inputs.nodeDir, path.join(stage, 'node'));
    copyTree(inputs.tillDistDir, path.join(stage, 'till-dist'));
    copyTree(inputs.downloadsDir, path.join(stage, 'downloads'));
    copyTree(inputs.migrationsDir, path.join(stage, 'migrations'));
    copyTree(inputs.systemdDir ?? DEFAULT_SYSTEMD_DIR, path.join(stage, 'systemd'));
    fs.rmSync(path.join(stage, 'app/src/db/migrations'), { recursive: true, force: true });
    copyTree(inputs.migrationsDir, path.join(stage, 'app/src/db/migrations'));
    fs.mkdirSync(path.join(stage, 'bin'));
    fs.writeFileSync(path.join(stage, 'bin/pos-hub'), HUB_LAUNCHER, { mode: 0o755 });
    fs.writeFileSync(path.join(stage, 'bin/pos-hub-updater'), UPDATER_LAUNCHER, { mode: 0o755 });

    const tree = walkTree(stage);
    const files: Record<string, string> = {};
    for (const f of tree.files) files[f] = sha256File(path.join(stage, f));
    const symlinks: Record<string, string> = {};
    for (const l of tree.symlinks) symlinks[l] = fs.readlinkSync(path.join(stage, l));

    const manifest: ReleaseManifest = {
      version: opts.version,
      nodeVersion: opts.nodeVersion,
      minHelperVersion: opts.minHelperVersion,
      helpers: inputs.helpers.map((h) => ({
        platform: h.platform,
        version: h.version,
        file: h.file,
        sha256: files[`downloads/${h.file}`] ?? '',
      })),
      files,
      symlinks,
    };
    fs.writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    const tarball = path.join(opts.outDir, `pos-hub-${opts.version}-linux-x64.tar.zst`);
    execFileSync(
      'sh',
      ['-c', 'tar -cf - -C "$1" . | zstd -19 -q -f -o "$2"', 'sh', stage, tarball],
      {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      },
    );

    const key =
      typeof opts.signingKey === 'string' ? createPrivateKey(opts.signingKey) : opts.signingKey;
    const digest = createHash('sha256').update(fs.readFileSync(tarball)).digest();
    const sigFile = `${tarball}.sig`;
    fs.writeFileSync(sigFile, `${sign(null, digest, key).toString('base64')}\n`);
    return Promise.resolve({ tarball, sigFile, manifest });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
};

// ---- CLI (CI entry) ----

const arg = (argv: string[], name: string): string => {
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  if (v === undefined) throw new Error(`missing --${name}`);
  return v;
};

export const main = async (argv: string[], env: NodeJS.ProcessEnv): Promise<void> => {
  const pem = env.POS_RELEASE_SIGNING_KEY;
  if (pem === undefined || pem === '') throw new Error('POS_RELEASE_SIGNING_KEY is not set');
  const helperVersion = arg(argv, 'helper-version');
  const r = await buildRelease({
    version: arg(argv, 'version'),
    outDir: path.resolve(arg(argv, 'out')),
    inputs: {
      appDir: path.resolve(arg(argv, 'app')),
      nodeDir: path.resolve(arg(argv, 'node')),
      tillDistDir: path.resolve(arg(argv, 'till')),
      downloadsDir: path.resolve(arg(argv, 'downloads')),
      migrationsDir: path.resolve(arg(argv, 'migrations')),
      helpers: [
        { platform: 'windows', version: helperVersion, file: 'pos-print-helper-windows-x64.exe' },
        { platform: 'linux', version: helperVersion, file: 'pos-print-helper-linux-x64' },
        { platform: 'android', version: helperVersion, file: 'pos-print-helper.apk' },
      ],
    },
    minHelperVersion: arg(argv, 'min-helper-version'),
    nodeVersion: arg(argv, 'node-version'),
    signingKey: pem,
  });
  console.log(`${r.tarball}\n${r.sigFile}`);
};

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2), process.env).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
