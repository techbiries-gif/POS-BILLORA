import * as net from 'node:net';
import type { PrinterFault } from './types.js';

export interface SendOptions {
  connectTimeoutMs?: number;
  /** Budget for writing, flushing and the printer closing the connection after our FIN. */
  writeTimeoutMs?: number;
}

export type SendResult = { ok: true } | { ok: false; fault: PrinterFault; bytesWritten: number };

export const faultForCode = (code: string | undefined): PrinterFault => {
  switch (code) {
    case 'ECONNREFUSED':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'ENOTFOUND':
    case 'EHOSTDOWN':
      return 'offline';
    case 'ETIMEDOUT':
      return 'timeout';
    default:
      return 'unknown';
  }
};

/**
 * Sends raw bytes over TCP. Succeeds only when everything was written, we ended the stream and the
 * peer closed cleanly. `bytesWritten` is what the kernel accepted: 0 means nothing reached the
 * wire, so a retry cannot double-print; anything above 0 means the outcome is uncertain.
 */
export const sendRaw = (
  target: { host: string; port: number },
  bytes: Uint8Array,
  opts: SendOptions = {},
): Promise<SendResult> => {
  const connectMs = opts.connectTimeoutMs ?? 3000;
  const writeMs = opts.writeTimeoutMs ?? 10_000;
  return new Promise((resolve) => {
    const sock = net.connect({ host: target.host, port: target.port });
    let connected = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (r: SendResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      sock.destroy();
      resolve(r);
    };
    const fail = (fault: PrinterFault): void =>
      finish({ ok: false, fault, bytesWritten: sock.bytesWritten });

    timer = setTimeout(() => fail('timeout'), connectMs);
    sock.once('connect', () => {
      connected = true;
      clearTimeout(timer);
      timer = setTimeout(() => fail('timeout'), writeMs);
      sock.write(bytes);
      sock.end();
    });
    sock.on('error', (e: NodeJS.ErrnoException) => {
      const f = faultForCode(e.code);
      fail(connected ? (f === 'timeout' ? 'timeout' : 'unknown') : f);
    });
    sock.on('close', (hadError) => {
      if (hadError) return fail('unknown');
      if (!connected) return fail('offline');
      if (sock.bytesWritten < bytes.length) return fail('unknown');
      finish({ ok: true });
    });
  });
};
