import * as net from 'node:net';
import { faultForCode } from './send.js';
import type { PrinterFault } from './types.js';

export interface StatusOptions {
  connectTimeoutMs?: number;
  /** Budget for the three status replies once connected. */
  timeoutMs?: number;
}

export type StatusResult = { ok: true } | { ok: false; fault: PrinterFault };

const QUERY = Uint8Array.from([0x10, 0x04, 0x01, 0x10, 0x04, 0x02, 0x10, 0x04, 0x04]);

/** Epson DLE EOT 1, 2, 4: printer status, offline cause, roll paper sensor. */
export const interpretStatus = (n1: number, n2: number, n4: number): StatusResult => {
  if ((n4 & 0x60) === 0x60) return { ok: false, fault: 'paper_out' };
  if (n2 & 0x04) return { ok: false, fault: 'cover_open' };
  if (n1 & 0x08) return { ok: false, fault: 'offline' };
  return { ok: true };
};

export const queryStatus = (
  target: { host: string; port: number },
  opts: StatusOptions = {},
): Promise<StatusResult> => {
  const connectMs = opts.connectTimeoutMs ?? 3000;
  const replyMs = opts.timeoutMs ?? 2000;
  return new Promise((resolve) => {
    const sock = net.connect({ host: target.host, port: target.port });
    const got: number[] = [];
    let connected = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (r: StatusResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      sock.destroy();
      resolve(r);
    };
    timer = setTimeout(() => finish({ ok: false, fault: 'timeout' }), connectMs);
    sock.once('connect', () => {
      connected = true;
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, fault: 'timeout' }), replyMs);
      sock.write(QUERY);
    });
    sock.on('data', (chunk: Buffer) => {
      got.push(...chunk);
      if (got.length >= 3) finish(interpretStatus(got[0] ?? 0, got[1] ?? 0, got[2] ?? 0));
    });
    sock.on('error', (e: NodeJS.ErrnoException) => {
      const f = faultForCode(e.code);
      finish({ ok: false, fault: connected ? 'offline' : f === 'unknown' ? 'offline' : f });
    });
    sock.on('close', () => finish({ ok: false, fault: connected ? 'timeout' : 'offline' }));
  });
};
