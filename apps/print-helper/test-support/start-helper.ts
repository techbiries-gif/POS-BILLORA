import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StartHelperOptions {
  /** Defaults to a free port (never 9123, which the till's Playwright suite may use). */
  port?: number;
  /** The hub domain the helper's origin gate accepts: `https://h-<id>.hub.<hubDomain>`. */
  hubDomain: string;
  /** Defaults to a fresh temp dir that `stop`/`kill` remove. A given dir is left in place. */
  dataDir?: string;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  /** How long to wait for `/v1/hello`. Default 20s. */
  startupTimeoutMs?: number;
}

export interface RunningHelper {
  port: number;
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** An origin the helper accepts (`https://h-testhub.hub.<hubDomain>`). */
  origin: string;
  dataDir: string;
  /** Graceful stop (SIGTERM by default); resolves once the process has exited. */
  stop(signal?: NodeJS.Signals): Promise<void>;
  /** SIGKILL and wait. */
  kill(): Promise<void>;
}

const HELPER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

/** Spawns the real helper from source (`tsx src/cli.ts`) and waits until `/v1/hello` answers. */
export async function startHelper(opts: StartHelperOptions): Promise<RunningHelper> {
  const port = opts.port ?? (await freePort());
  const ownsDir = opts.dataDir === undefined;
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(tmpdir(), 'pos-helper-'));
  const child: ChildProcess = spawn(
    // `node --import tsx`, not the tsx launcher binary: the launcher forks a child, so a signal sent to it
    // can leave the real helper running and holding the port.
    process.execPath,
    ['--import', 'tsx', 'src/cli.ts'],
    {
      cwd: HELPER_DIR,
      env: {
        ...process.env,
        POS_HELPER_PORT: String(port),
        POS_HELPER_HUB_DOMAIN: opts.hubDomain,
        POS_HELPER_DATA_DIR: dataDir,
        POS_HELPER_LOG_LEVEL: opts.logLevel ?? 'warn',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  let exited = false;
  const exitP = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true;
      resolve();
    });
  });
  const cleanup = (): void => {
    if (ownsDir) rmSync(dataDir, { recursive: true, force: true });
  };
  const url = `http://127.0.0.1:${port}`;

  const deadline = Date.now() + (opts.startupTimeoutMs ?? 20_000);
  for (;;) {
    if (exited) {
      cleanup();
      throw new Error(`print helper exited during startup:\n${output}`);
    }
    try {
      const r = await fetch(`${url}/v1/hello`);
      if (r.ok) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      await exitP;
      cleanup();
      throw new Error(`print helper did not answer /v1/hello in time:\n${output}`);
    }
    await sleep(50);
  }

  const end = async (signal: NodeJS.Signals): Promise<void> => {
    if (!exited) {
      child.kill(signal);
      const t = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exitP;
      clearTimeout(t);
    }
    cleanup();
  };
  return {
    port,
    url,
    origin: `https://h-testhub.hub.${opts.hubDomain}`,
    dataDir,
    stop: (signal = 'SIGTERM') => end(signal),
    kill: () => end('SIGKILL'),
  };
}
