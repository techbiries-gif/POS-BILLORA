import * as net from 'node:net';
import { pathToFileURL } from 'node:url';
import { decodeEscPos } from './escpos-decode.js';

export type SimMode =
  'ok' | 'paper_out' | 'cover_open' | 'refuse' | 'blackhole' | 'drop_mid_job' | 'slow';

export interface PrinterSim {
  port: number;
  /** Switch behaviour; resolves once the listener state matches (matters for `refuse`). */
  setMode(m: SimMode): Promise<void>;
  jobs(): Uint8Array[];
  text(): string[];
  close(): Promise<void>;
}

export interface PrinterSimOptions {
  port?: number;
  mode?: SimMode;
  /** Interface to listen on (default 127.0.0.1; the CLI/LAN tests may pass 0.0.0.0). */
  host?: string;
  /** Called with a job's bytes when its connection ends (used by the CLI). */
  onJob?: (bytes: Uint8Array) => void;
}

/**
 * Epson real-time status (DLE EOT n) reply: one byte, fixed bits 1 and 4 set (0x12 baseline).
 *  n=1 printer status: 0x12 (bit 3 offline clear)
 *  n=2 offline cause: 0x12; bit 2 (0x04) set when cover open -> 0x16
 *  n=3 error status: 0x12
 *  n=4 roll paper sensor: 0x12; bits 5 and 6 (0x60) set when paper out -> 0x72
 *      (paper near-end, bits 2-3, is not used)
 */
export function statusByte(n: number, mode: SimMode): number {
  let b = 0x12;
  if (n === 2 && mode === 'cover_open') b |= 0x04;
  if (n === 4 && mode === 'paper_out') b |= 0x60;
  return b;
}

const DROP_AFTER = 64;
const SLOW_CHUNK = 32;
const SLOW_MS = 50;

export async function startPrinterSim(opts: PrinterSimOptions = {}): Promise<PrinterSim> {
  let mode: SimMode = opts.mode ?? 'ok';
  const jobList: number[][] = [];
  const sockets = new Set<net.Socket>();
  const timers = new Set<NodeJS.Timeout>();
  let server: net.Server | undefined;
  let port = 0;

  const handle = (sock: net.Socket): void => {
    sockets.add(sock);
    sock.on('error', () => undefined);
    if (mode === 'blackhole') {
      sock.pause();
      sock.on('close', () => sockets.delete(sock));
      return;
    }
    let job: number[] | undefined;
    let pending: number[] = [];
    let dropped = false;
    const queue: number[] = [];
    let timer: NodeJS.Timeout | undefined;

    const process = (bytes: number[]): void => {
      const buf = [...pending, ...bytes];
      pending = [];
      let i = 0;
      while (i < buf.length && !dropped) {
        const b = buf[i] as number;
        if (b === 0x10) {
          if (i + 1 >= buf.length || (buf[i + 1] === 0x04 && i + 2 >= buf.length)) {
            pending = buf.slice(i);
            return;
          }
          if (buf[i + 1] === 0x04) {
            sock.write(Uint8Array.from([statusByte(buf[i + 2] as number, mode)]));
            i += 3;
            continue;
          }
        }
        if (job === undefined) {
          job = [];
          jobList.push(job);
        }
        job.push(b);
        i += 1;
        if (mode === 'drop_mid_job' && job.length >= DROP_AFTER) {
          dropped = true;
          // RST (not FIN) so the client sees a failure even if it already sent everything.
          sock.resetAndDestroy();
        }
      }
    };

    const stopTimer = (): void => {
      if (timer) {
        clearInterval(timer);
        timers.delete(timer);
        timer = undefined;
      }
    };

    sock.on('data', (chunk: Buffer) => {
      if (mode === 'slow') {
        queue.push(...chunk);
        if (!timer) {
          timer = setInterval(() => {
            if (sock.destroyed) return stopTimer();
            process(queue.splice(0, SLOW_CHUNK));
          }, SLOW_MS);
          timers.add(timer);
        }
      } else {
        process([...chunk]);
      }
    });
    sock.on('close', () => {
      stopTimer();
      // Slow mode: bytes still queued were received, so process them before recording the job.
      if (queue.length > 0 && !dropped) process(queue.splice(0));
      sockets.delete(sock);
      if (job !== undefined) opts.onJob?.(Uint8Array.from(job));
    });
  };

  const listen = (p: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const s = net.createServer(handle);
      s.once('error', reject);
      s.listen(p, opts.host ?? '127.0.0.1', () => {
        s.removeListener('error', reject);
        server = s;
        port = (s.address() as net.AddressInfo).port;
        resolve();
      });
    });
  const unlisten = (): Promise<void> =>
    new Promise((resolve) => {
      const s = server;
      server = undefined;
      if (!s) return resolve();
      s.close(() => resolve());
    });

  await listen(opts.port ?? 0);
  if (mode === 'refuse') await unlisten();

  return {
    get port() {
      return port;
    },
    async setMode(m) {
      mode = m;
      if (m === 'refuse') await unlisten();
      else if (!server) await listen(port);
    },
    jobs: () => jobList.map((j) => Uint8Array.from(j)),
    text: () =>
      jobList.map((j) =>
        decodeEscPos(Uint8Array.from(j))
          .filter((o) => o.op === 'text')
          .map((o) => o.value ?? '')
          .join('\n'),
      ),
    async close() {
      for (const t of timers) clearInterval(t);
      timers.clear();
      for (const s of sockets) s.destroy();
      await unlisten();
    },
  };
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const sim = await startPrinterSim({
    port: Number(arg('port', '9100')),
    mode: arg('mode', 'ok') as SimMode,
    onJob: (bytes) => {
      for (const op of decodeEscPos(bytes)) {
        if (op.op === 'text') console.log(op.value);
        else if (op.op === 'cut') console.log('---------- cut ----------');
        else if (op.op === 'drawer') console.log('[drawer kick]');
      }
    },
  });
  console.log(`printer-sim listening on 127.0.0.1:${sim.port} (mode ${arg('mode', 'ok')})`);
  process.on('SIGINT', () => {
    void sim.close().then(() => process.exit(0));
  });
}
