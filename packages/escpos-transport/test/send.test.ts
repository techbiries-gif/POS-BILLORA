import { afterEach, describe, expect, it } from 'vitest';
import { startPrinterSim } from '../test-support/index.js';
import type { PrinterSim } from '../test-support/index.js';
import { queryStatus, sendRaw } from '../src/index.js';

let sim: PrinterSim | undefined;
afterEach(async () => {
  await sim?.close();
  sim = undefined;
});
const target = (s: PrinterSim) => ({ host: '127.0.0.1', port: s.port });
const payload = (n: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => 0x41 + (i % 26));

describe('sendRaw', () => {
  it('delivers bytes to an ok printer', async () => {
    sim = await startPrinterSim();
    const bytes = payload(300);
    const r = await sendRaw(target(sim), bytes);
    expect(r).toEqual({ ok: true });
    await new Promise((res) => setTimeout(res, 20));
    expect(sim.jobs()).toHaveLength(1);
    expect(sim.jobs()[0]).toEqual(bytes);
  });

  it('refuse: offline, bytesWritten 0', async () => {
    sim = await startPrinterSim({ mode: 'refuse' });
    const r = await sendRaw(target(sim), payload(300));
    expect(r).toEqual({ ok: false, fault: 'offline', bytesWritten: 0 });
  });

  it('drop_mid_job: not ok, some bytes written (cannot be retried safely)', async () => {
    sim = await startPrinterSim({ mode: 'drop_mid_job' });
    const r = await sendRaw(target(sim), payload(4096));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.bytesWritten).toBeGreaterThan(0);
  });

  it('blackhole: timeout with bytesWritten > 0', async () => {
    sim = await startPrinterSim({ mode: 'blackhole' });
    const r = await sendRaw(target(sim), payload(300), { writeTimeoutMs: 200 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fault).toBe('timeout');
      expect(r.bytesWritten).toBeGreaterThan(0);
    }
  });
});

describe('queryStatus', () => {
  it('ok', async () => {
    sim = await startPrinterSim();
    expect(await queryStatus(target(sim))).toEqual({ ok: true });
  });
  it('paper_out', async () => {
    sim = await startPrinterSim({ mode: 'paper_out' });
    expect(await queryStatus(target(sim))).toEqual({ ok: false, fault: 'paper_out' });
  });
  it('cover_open', async () => {
    sim = await startPrinterSim({ mode: 'cover_open' });
    expect(await queryStatus(target(sim))).toEqual({ ok: false, fault: 'cover_open' });
  });
  it('refuse -> offline', async () => {
    sim = await startPrinterSim({ mode: 'refuse' });
    expect(await queryStatus(target(sim))).toEqual({ ok: false, fault: 'offline' });
  });
  it('blackhole -> timeout', async () => {
    sim = await startPrinterSim({ mode: 'blackhole' });
    expect(await queryStatus(target(sim), { timeoutMs: 150 })).toEqual({
      ok: false,
      fault: 'timeout',
    });
  });
  it('does not create a print job', async () => {
    sim = await startPrinterSim();
    await queryStatus(target(sim));
    expect(sim.jobs()).toHaveLength(0);
  });
});
