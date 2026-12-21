import * as net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { drawerKickBytes, renderBytes } from '@pos-base/core';
import { decodeEscPos, startPrinterSim } from '../test-support/index.js';
import type { PrinterSim, SimMode } from '../test-support/index.js';

const sims: PrinterSim[] = [];
afterEach(async () => {
  await Promise.all(sims.splice(0).map((s) => s.close()));
});
async function sim(mode?: SimMode): Promise<PrinterSim> {
  const s = await startPrinterSim(mode ? { mode } : {});
  sims.push(s);
  return s;
}
async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}
function connect(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}
async function query(port: number, n: number): Promise<number> {
  const s = await connect(port);
  const reply = new Promise<number>((resolve) => s.once('data', (d) => resolve(d[0] ?? -1)));
  s.write(Uint8Array.from([0x10, 0x04, n]));
  const v = await reply;
  s.destroy();
  return v;
}

describe('decodeEscPos', () => {
  it('decodes real core output: init, text, cut', () => {
    const bytes = renderBytes([{ kind: 'text', text: 'HELLO' }, { kind: 'cut' }], { width: 48 });
    const ops = decodeEscPos(bytes);
    expect(ops[0]).toEqual({ op: 'init' });
    expect(ops).toContainEqual({ op: 'text', value: 'HELLO' });
    expect(ops.at(-1)).toEqual({ op: 'cut' });
  });
  it('decodes the drawer kick', () => {
    expect(decodeEscPos(drawerKickBytes())).toEqual([{ op: 'drawer', pin: 0 }]);
    expect(decodeEscPos(Uint8Array.from([0x1b, 0x70, 0, 25, 250]))).toEqual([
      { op: 'drawer', pin: 0 },
    ]);
  });
  it('maps enye and decodes status queries', () => {
    const ops = decodeEscPos(Uint8Array.from([0x50, 0xa4, 0xa5, 0x0a, 0x10, 0x04, 0x02]));
    expect(ops).toEqual([
      { op: 'text', value: 'PñÑ' },
      { op: 'status_query', value: '2' },
    ]);
  });
});

describe('printer sim', () => {
  it('records a job and exposes decoded text', async () => {
    const s = await sim();
    const c = await connect(s.port);
    c.end(
      Buffer.from(renderBytes([{ kind: 'text', text: 'HELLO' }, { kind: 'cut' }], { width: 48 })),
    );
    await until(() => s.jobs().length === 1 && s.text()[0]?.includes('HELLO') === true);
    expect(s.text()[0]).toContain('HELLO');
  });

  it('replies to status queries for each mode and records no job', async () => {
    const s = await sim();
    expect(await Promise.all([1, 2, 3, 4].map((n) => query(s.port, n)))).toEqual([
      0x12, 0x12, 0x12, 0x12,
    ]);
    s.setMode('paper_out');
    expect(await query(s.port, 4)).toBe(0x72);
    expect(await query(s.port, 2)).toBe(0x12);
    s.setMode('cover_open');
    expect(await query(s.port, 2)).toBe(0x16);
    expect(await query(s.port, 4)).toBe(0x12);
    expect(s.jobs()).toHaveLength(0);
  });

  it('refuse gives ECONNREFUSED and can recover on the same port', async () => {
    const s = await sim('refuse');
    await expect(connect(s.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await s.setMode('ok');
    const c = await connect(s.port);
    c.destroy();
  });

  it('drop_mid_job destroys the socket after 64 bytes', async () => {
    const s = await sim('drop_mid_job');
    const c = await connect(s.port);
    const closed = new Promise<void>((r) => c.once('close', () => r()));
    c.on('error', () => undefined);
    c.write(Buffer.alloc(200, 0x41));
    await closed;
    expect(s.jobs()).toHaveLength(1);
    expect(s.jobs()[0]?.length).toBe(64);
  });

  it('blackhole accepts but never reads', async () => {
    const s = await sim('blackhole');
    const c = await connect(s.port);
    c.write(Buffer.alloc(100, 0x41));
    await new Promise((r) => setTimeout(r, 100));
    expect(s.jobs()).toHaveLength(0);
    c.destroy();
  });

  it('slow reads 32 bytes per 50ms', async () => {
    const s = await sim('slow');
    const c = await connect(s.port);
    c.write(Buffer.alloc(96, 0x41));
    await new Promise((r) => setTimeout(r, 70));
    const early = s.jobs()[0]?.length ?? 0;
    expect(early).toBeLessThan(96);
    await until(() => (s.jobs()[0]?.length ?? 0) === 96);
    c.destroy();
  });
});
