/** Launcher for the real hub as a separate OS process (see hub-process.ts). */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StartSystemHubOptions {
  dataDir: string;
  /** Defaults to a free port; `restart()` reuses whatever port was bound. */
  port?: number;
  tillDistDir: string;
  /** `FakeCloudServer.url` */
  cloudUrl: string;
  env?: Record<string, string>;
  /** Default 30 s. */
  startupTimeoutMs?: number;
}

export interface SystemHub {
  port: number;
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** Pid of the current process (changes on `restart`). */
  readonly pid: number;
  /** Captured stdout + stderr of every process of this hub, for failure messages. */
  logs(): string;
  /** SIGTERM and wait for exit. */
  stop(): Promise<void>;
  /** SIGKILL and wait for exit. */
  kill(): Promise<void>;
  /** Kill (if running) then start again on the same dataDir and port; resolves once ready. */
  restart(): Promise<void>;
}

const HUB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

export const startSystemHub = async (opts: StartSystemHubOptions): Promise<SystemHub> => {
  const port = opts.port ?? (await freePort());
  const url = `http://127.0.0.1:${port}`;
  let output = '';
  let child: ChildProcess | undefined;
  let exitP: Promise<void> = Promise.resolve();
  let exited = true;

  const spawnOnce = async (): Promise<void> => {
    const c = spawn(
      // `node --import tsx`, not the tsx launcher: the launcher forks a child, so SIGKILL would
      // leave the real hub running and holding the port.
      process.execPath,
      ['--import', 'tsx', path.join(HUB_DIR, 'test-support', 'hub-process.ts')],
      {
        cwd: HUB_DIR,
        env: {
          ...process.env,
          ...opts.env,
          SYS_HUB_DATA_DIR: opts.dataDir,
          SYS_HUB_PORT: String(port),
          SYS_HUB_TILL_DIST: opts.tillDistDir,
          SYS_HUB_CLOUD_URL: opts.cloudUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    child = c;
    exited = false;
    output += `\n--- hub process ${c.pid ?? '?'} starting ---\n`;
    let ready = false;
    c.stdout?.on('data', (d: Buffer) => {
      output += d.toString();
      if (d.toString().includes('READY')) ready = true;
    });
    c.stderr?.on('data', (d: Buffer) => (output += d.toString()));
    exitP = new Promise<void>((resolve) => {
      c.once('exit', () => {
        exited = true;
        resolve();
      });
    });
    const deadline = Date.now() + (opts.startupTimeoutMs ?? 30_000);
    for (;;) {
      if (exited) throw new Error(`hub exited during startup:\n${output}`);
      if (ready) {
        try {
          await fetch(`${url}/readyz`);
          return;
        } catch {
          // not accepting yet
        }
      }
      if (Date.now() > deadline) {
        c.kill('SIGKILL');
        await exitP;
        throw new Error(`hub did not become ready in time:\n${output}`);
      }
      await sleep(50);
    }
  };

  const end = async (signal: NodeJS.Signals): Promise<void> => {
    if (child && !exited) {
      child.kill(signal);
      const t = setTimeout(() => child?.kill('SIGKILL'), 10_000);
      await exitP;
      clearTimeout(t);
    }
  };

  await spawnOnce();
  return {
    port,
    url,
    get pid(): number {
      return child?.pid ?? 0;
    },
    logs: () => output,
    stop: () => end('SIGTERM'),
    kill: () => end('SIGKILL'),
    async restart(): Promise<void> {
      await end('SIGKILL');
      await spawnOnce();
    },
  };
};
