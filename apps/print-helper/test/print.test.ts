import type * as http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { queryStatus, sendRaw } from '@pos-base/escpos-transport';
import {
  decodeEscPos,
  startPrinterSim,
  type PrinterSim,
  type SimMode,
} from '@pos-base/escpos-transport/test-support';
import { loadConfig } from '../src/config.js';
import { JobStore } from '../src/jobs.js';
import { memoryLogger } from '../src/log.js';
import { createPrintHandlers } from '../src/print.js';
import { createServer, listen } from '../src/server.js';
import { HELPER_VERSION } from '../src/version.js';
import { sampleSaleBytes } from './fixtures.js';

const HUB = 'example.test';
const ORIGIN = `https://h-abc123.hub.${HUB}`;
/** The private host the till sends; tests redirect it to the loopback simulator. */
const FAKE_HOST = '192.168.1.50';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const servers: http.Server[] = [];
const sims: PrinterSim[] = [];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ph-print-'));
});
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  for (const s of sims.splice(0)) await s.close();
});

async function sim(mode: SimMode = 'ok') {
  const s = await startPrinterSim({ mode });
  sims.push(s);
  return s;
}

const toLoopback = (t: { host: string; port: number }) => ({ host: '127.0.0.1', port: t.port });
const loopSend: typeof sendRaw = (t, b, o) => sendRaw(toLoopback(t), b, o);
const loopStatus: typeof queryStatus = (t, o) => queryStatus(toLoopback(t), o);

type Over = Partial<Parameters<typeof createPrintHandlers>[0]>;

async function helper(over: Over = {}, cap?: number) {
  const log = memoryLogger();
  const jobs = JobStore.load(dir, log, cap === undefined ? {} : { cap });
  const handlers = createPrintHandlers({
    jobs,
    log,
    send: loopSend,
    status: loopStatus,
    sendOpts: { connectTimeoutMs: 500, writeTimeoutMs: 300 },
    statusOpts: { timeoutMs: 500 },
    ...over,
  });
  const config = loadConfig({ POS_HELPER_HUB_DOMAIN: HUB }, 'linux', '/home/x');
  const server = createServer({
    config,
    version: HELPER_VERSION,
    platform: 'linux',
    log,
    handlers,
  });
  servers.push(server);
  const addr = await listen(server, 0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(base + p, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  return { log, jobs, post };
}

const bytes = sampleSaleBytes();
const b64 = Buffer.from(bytes).toString('base64');
const req = (s: PrinterSim, jobId = 'job-1', host = FAKE_HOST) => ({
  jobId,
  printer: { host, port: s.port },
  bytesBase64: b64,
});

describe('POST /v1/print', () => {
  it('ok -> printed, sim bytes identical, SALES INVOICE and a drawer op', async () => {
    const s = await sim();
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ jobId: 'job-1', status: 'printed', duplicate: false });
    expect(s.jobs()).toHaveLength(1);
    expect(Buffer.from(s.jobs()[0] ?? []).equals(Buffer.from(bytes))).toBe(true);
    expect(decodeEscPos(s.jobs()[0] ?? new Uint8Array()).some((o) => o.op === 'drawer')).toBe(true);
    expect(s.text()[0]).toContain('SALES INVOICE');
  });

  it('same jobId twice sequentially -> one sim job, second duplicate', async () => {
    const s = await sim();
    const h = await helper();
    await h.post('/v1/print', req(s));
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({ jobId: 'job-1', status: 'printed', duplicate: true });
    expect(s.jobs()).toHaveLength(1);
  });

  it('same jobId twice concurrently -> one sim job (Review Focus 2)', async () => {
    const s = await sim('slow');
    // slow mode only reads in 32-byte chunks, so it never answers the 9-byte status query: stub it.
    const h = await helper({
      status: () => Promise.resolve({ ok: true }),
      sendOpts: { connectTimeoutMs: 500, writeTimeoutMs: 15_000 },
    });
    const [a, b] = await Promise.all([
      h.post('/v1/print', req(s)),
      (async () => {
        await sleep(100);
        return h.post('/v1/print', req(s));
      })(),
    ]);
    expect(a.json['status']).toBe('printed');
    expect(a.json['duplicate']).toBe(false);
    expect(b.json['status']).toBe('printed');
    expect(b.json['duplicate']).toBe(true);
    expect(s.jobs()).toHaveLength(1);
  }, 30_000);

  it('refuse -> failed + offline', async () => {
    const s = await sim();
    s.setMode('refuse');
    await sleep(100);
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({
      jobId: 'job-1',
      status: 'failed',
      fault: 'offline',
      duplicate: false,
    });
  });

  it('paper_out -> failed + paper_out, zero bytes sent', async () => {
    const s = await sim('paper_out');
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({
      jobId: 'job-1',
      status: 'failed',
      fault: 'paper_out',
      duplicate: false,
    });
    expect(s.jobs()).toHaveLength(0);
  });

  it('drop_mid_job -> uncertain (Review Focus 3), never retried', async () => {
    const s = await sim('drop_mid_job');
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.json['status']).toBe('uncertain');
    expect(r.json['duplicate']).toBe(false);
    const again = await h.post('/v1/print', req(s));
    expect(again.json['status']).toBe('uncertain');
    expect(again.json['duplicate']).toBe(true);
    expect(s.jobs()).toHaveLength(1);
  });

  it('blackhole from the start -> failed + timeout (status query times out, nothing sent)', async () => {
    const s = await sim('blackhole');
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({
      jobId: 'job-1',
      status: 'failed',
      fault: 'timeout',
      duplicate: false,
    });
  });

  it('blackhole after a good status check -> uncertain after the write timeout', async () => {
    const s = await sim('blackhole');
    const h = await helper({ status: () => Promise.resolve({ ok: true }) });
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({
      jobId: 'job-1',
      status: 'uncertain',
      fault: 'timeout',
      duplicate: false,
    });
  });

  it('restart: a printed jobId still answers duplicate from jobs.json', async () => {
    const s = await sim();
    const h1 = await helper();
    await h1.post('/v1/print', req(s));
    const h2 = await helper();
    const r = await h2.post('/v1/print', req(s));
    expect(r.json).toEqual({ jobId: 'job-1', status: 'printed', duplicate: true });
    expect(s.jobs()).toHaveLength(1);
    const file = readFileSync(path.join(dir, 'jobs.json'), 'utf8');
    expect(file).not.toContain(b64);
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a provisional (crashed mid-send) record answers uncertain + duplicate', async () => {
    const s = await sim();
    writeFileSync(
      path.join(dir, 'jobs.json'),
      JSON.stringify([
        { jobId: 'job-1', status: 'uncertain', fault: 'unknown', at: '2026-12-07T00:00:00.000Z' },
      ]),
    );
    const h = await helper();
    const r = await h.post('/v1/print', req(s));
    expect(r.json).toEqual({
      jobId: 'job-1',
      status: 'uncertain',
      fault: 'unknown',
      duplicate: true,
    });
    expect(s.jobs()).toHaveLength(0);
  });

  it('writes a provisional record before sending', async () => {
    const s = await sim();
    let seen: unknown;
    const h = await helper({
      send: (t, b, o) => {
        seen = JSON.parse(readFileSync(path.join(dir, 'jobs.json'), 'utf8'));
        return loopSend(t, b, o);
      },
    });
    await h.post('/v1/print', req(s));
    expect(seen).toMatchObject([{ jobId: 'job-1', status: 'uncertain', fault: 'unknown' }]);
  });

  it('non-private printer host -> 400 printer_not_private, nothing sent', async () => {
    const s = await sim();
    const h = await helper();
    const r = await h.post('/v1/print', req(s, 'job-1', '8.8.8.8'));
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: 'printer_not_private' });
    expect(s.jobs()).toHaveLength(0);
  });

  it('logs one line per print without bytes or text', async () => {
    const s = await sim();
    const h = await helper();
    await h.post('/v1/print', req(s));
    const all = h.log.lines.join('\n');
    expect(all).toContain('"jobId":"job-1"');
    expect(all).toContain('192.168.1.50:');
    expect(all).not.toContain(b64.slice(0, 40));
    expect(all).not.toContain('SALES INVOICE');
  });
});

describe('POST /v1/printer-status', () => {
  it('ok and paper_out', async () => {
    const s = await sim();
    const h = await helper();
    const body = { printer: { host: FAKE_HOST, port: s.port } };
    expect((await h.post('/v1/printer-status', body)).json).toEqual({ ok: true });
    s.setMode('paper_out');
    expect((await h.post('/v1/printer-status', body)).json).toEqual({
      ok: false,
      fault: 'paper_out',
    });
  });
});

describe('JobStore', () => {
  it('evicts the oldest beyond the cap', async () => {
    const s = await sim();
    const h = await helper({}, 3);
    for (const id of ['a', 'b', 'c', 'd']) await h.post('/v1/print', req(s, id));
    expect(h.jobs.get('a')).toBeUndefined();
    expect(h.jobs.get('d')?.status).toBe('printed');
    const stored = JSON.parse(readFileSync(path.join(dir, 'jobs.json'), 'utf8')) as unknown[];
    expect(stored).toHaveLength(3);
  });

  it('corrupt or missing jobs.json starts empty with a warning', () => {
    const log1 = memoryLogger();
    expect(JobStore.load(dir, log1).size).toBe(0);
    expect(existsSync(path.join(dir, 'jobs.json'))).toBe(false);
    writeFileSync(path.join(dir, 'jobs.json'), '{not json');
    const log2 = memoryLogger();
    expect(JobStore.load(dir, log2).size).toBe(0);
    expect(log2.lines.join('\n')).toContain('"level":"warn"');
  });

  it('serialises concurrent writes without leaving temp files', async () => {
    const log = memoryLogger();
    const jobs = JobStore.load(dir, log);
    const at = new Date().toISOString();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        jobs.put({ jobId: `j${String(i)}`, status: 'printed', at }),
      ),
    );
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(JobStore.load(dir, log).size).toBe(20);
  });
});
