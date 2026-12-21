// Contract conformance suite: runs against ANY print helper (PC or Android) over HTTP.
// See conformance/README.md. Env: HELPER_URL, HELPER_HUB_ORIGIN, PRINTER_HOST_FOR_HELPER, PRINTER_PORT.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type * as http from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startPrinterSim,
  type PrinterSim,
  type SimMode,
} from '@pos-base/escpos-transport/test-support';
import { HelperHello, MAX_BODY_BYTES } from '../contract/index.js';
import { loadConfig } from '../src/config.js';
import { JobStore } from '../src/jobs.js';
import { memoryLogger } from '../src/log.js';
import { createPrintHandlers } from '../src/print.js';
import { createServer, listen } from '../src/server.js';
import { HELPER_VERSION } from '../src/version.js';
import { sampleSaleBytes } from '../test/fixtures.js';

const HUB_ORIGIN = process.env['HELPER_HUB_ORIGIN'] || 'https://h-conf1.hub.example.invalid';
const EVIL_ORIGIN = 'https://evil.example.com';

/** First non-internal RFC 1918 IPv4 of this machine. */
function firstPrivateIPv4(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [o1 = 0, o2 = 0] = a.address.split('.').map(Number);
      if (o1 === 10 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168)) {
        return a.address;
      }
    }
  }
  return undefined;
}

let base = '';
let inProcess: http.Server | undefined;
let dataDir: string | undefined;
let sim: PrinterSim;
let printerHost = '';
let bytes: Uint8Array;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeAll(async () => {
  printerHost = process.env['PRINTER_HOST_FOR_HELPER'] || firstPrivateIPv4() || '';
  if (printerHost === '') {
    throw new Error(
      'No private IPv4 address found for the printer simulator. The helper refuses loopback, ' +
        'so set PRINTER_HOST_FOR_HELPER (for example 10.0.2.2 for an Android emulator).',
    );
  }
  const portEnv = process.env['PRINTER_PORT'];
  sim = await startPrinterSim({
    host: '0.0.0.0',
    ...(portEnv ? { port: Number(portEnv) } : {}),
  });
  bytes = sampleSaleBytes();

  const url = process.env['HELPER_URL'];
  if (url) {
    base = url.replace(/\/+$/, '');
  } else {
    dataDir = mkdtempSync(path.join(tmpdir(), 'pos-conformance-'));
    const log = memoryLogger();
    const config = loadConfig({
      POS_HELPER_HUB_DOMAIN: 'example.invalid',
      POS_HELPER_DATA_DIR: dataDir,
    });
    const jobs = JobStore.load(dataDir, log);
    const handlers = createPrintHandlers({ jobs, log });
    inProcess = createServer({ config, version: HELPER_VERSION, platform: 'linux', log, handlers });
    const addr = await listen(inProcess, 0, '127.0.0.1');
    base = `http://127.0.0.1:${addr.port}`;
  }
});

afterAll(async () => {
  await sim?.close();
  if (inProcess) {
    inProcess.closeAllConnections();
    await new Promise((r) => inProcess?.close(r));
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: Headers;
  json: Record<string, unknown> | null;
}

async function call(
  method: string,
  route: string,
  opts: { origin?: string | null; body?: string; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const origin = opts.origin === undefined ? HUB_ORIGIN : opts.origin;
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (origin !== null) headers['origin'] = origin;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + route, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
  const text = await r.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text === '' ? null : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    json = null;
  }
  return { status: r.status, headers: r.headers, json };
}

const printBody = (jobId: string, payload: Uint8Array, host = printerHost, port = sim.port) =>
  JSON.stringify({
    jobId,
    printer: { host, port },
    bytesBase64: Buffer.from(payload).toString('base64'),
  });

const print = (jobId: string, payload: Uint8Array = bytes) =>
  call('POST', '/v1/print', { body: printBody(jobId, payload) });

/** Switches the simulator and waits for its listener to settle (refuse closes/reopens the port). */
async function mode(m: SimMode): Promise<void> {
  sim.setMode(m);
  await sleep(100);
}

async function jobsAfter(baseline: number, want: number): Promise<Uint8Array[]> {
  for (let i = 0; i < 40; i++) {
    if (sim.jobs().length - baseline >= want) break;
    await sleep(25);
  }
  await sleep(50); // let any unexpected extra job show up
  return sim.jobs().slice(baseline);
}

describe.sequential('print helper conformance', () => {
  beforeEach(async () => {
    await mode('ok');
  });

  describe('hello and origin rules', () => {
    it('GET /v1/hello without Origin returns the hello shape', async () => {
      const r = await call('GET', '/v1/hello', { origin: null });
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toContain('application/json');
      const hello = HelperHello.parse(r.json);
      expect(hello.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(hello.apiVersion).toBe(1);
      expect(['windows', 'linux', 'android']).toContain(hello.platform);
    });

    it('GET /v1/hello from a hub origin carries Allow-Origin and Vary', async () => {
      const r = await call('GET', '/v1/hello');
      expect(r.status).toBe(200);
      expect(r.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
      expect(r.headers.get('vary')).toMatch(/origin/i);
    });

    it('GET /v1/hello from an evil origin: 403 and no CORS headers', async () => {
      const r = await call('GET', '/v1/hello', { origin: EVIL_ORIGIN });
      expect(r.status).toBe(403);
      expect(r.json).toEqual({ error: 'origin_not_allowed' });
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('preflight from the hub origin: 204 with all five headers', async () => {
      const r = await call('OPTIONS', '/v1/print', {
        headers: {
          'access-control-request-method': 'POST',
          'access-control-request-private-network': 'true',
        },
      });
      expect(r.status).toBe(204);
      expect(r.headers.get('access-control-allow-origin')).toBe(HUB_ORIGIN);
      expect(r.headers.get('vary')).toMatch(/origin/i);
      expect(r.headers.get('access-control-allow-methods')).toBe('GET, POST');
      expect(r.headers.get('access-control-allow-headers')).toBe('content-type');
      expect(r.headers.get('access-control-allow-private-network')).toBe('true');
      expect(r.headers.get('access-control-max-age')).toBe('600');
    });

    it('preflight from an evil origin: 403 and no CORS headers', async () => {
      const r = await call('OPTIONS', '/v1/print', { origin: EVIL_ORIGIN });
      expect(r.status).toBe(403);
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
      expect(r.headers.get('access-control-allow-private-network')).toBeNull();
    });

    it('POST /v1/print without Origin: 403', async () => {
      const r = await call('POST', '/v1/print', {
        origin: null,
        body: printBody(randomUUID(), bytes),
      });
      expect(r.status).toBe(403);
      expect(r.json).toEqual({ error: 'origin_not_allowed' });
    });

    it('unknown route: 404', async () => {
      const r = await call('GET', '/v1/nope');
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: 'not_found' });
    });
  });

  describe('print', () => {
    it('ok: printed, not duplicate, printer gets the exact bytes', async () => {
      const before = sim.jobs().length;
      const jobId = randomUUID();
      const r = await print(jobId);
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ jobId, status: 'printed', duplicate: false });
      const got = await jobsAfter(before, 1);
      expect(got).toHaveLength(1);
      expect(Buffer.from(got[0] ?? new Uint8Array()).equals(Buffer.from(bytes))).toBe(true);
    });

    it('same jobId again: duplicate true and the printer still has one job', async () => {
      const before = sim.jobs().length;
      const jobId = randomUUID();
      const a = await print(jobId);
      const b = await print(jobId);
      expect(a.json).toEqual({ jobId, status: 'printed', duplicate: false });
      expect(b.json).toEqual({ jobId, status: 'printed', duplicate: true });
      expect(await jobsAfter(before, 1)).toHaveLength(1);
    });

    it('two parallel requests with one jobId: one printer job', async () => {
      const before = sim.jobs().length;
      const jobId = randomUUID();
      const [a, b] = await Promise.all([print(jobId), print(jobId)]);
      expect(a.json?.['status']).toBe('printed');
      expect(b.json?.['status']).toBe('printed');
      expect([a.json?.['duplicate'], b.json?.['duplicate']].sort()).toEqual([false, true]);
      expect(await jobsAfter(before, 1)).toHaveLength(1);
    });

    it('refuse: failed with offline, nothing printed', async () => {
      await mode('refuse');
      const before = sim.jobs().length;
      const jobId = randomUUID();
      const r = await print(jobId);
      expect(r.json).toEqual({ jobId, status: 'failed', fault: 'offline', duplicate: false });
      expect(sim.jobs().length).toBe(before);
    });

    it('paper_out: failed with paper_out, nothing printed', async () => {
      await mode('paper_out');
      const before = sim.jobs().length;
      const jobId = randomUUID();
      const r = await print(jobId);
      expect(r.json).toEqual({ jobId, status: 'failed', fault: 'paper_out', duplicate: false });
      await sleep(100);
      expect(sim.jobs().length).toBe(before);
    });

    it('drop_mid_job: uncertain (bytes were already written)', async () => {
      await mode('drop_mid_job');
      const big = new Uint8Array(bytes.length * Math.ceil(16_384 / bytes.length));
      for (let i = 0; i < big.length; i += bytes.length) big.set(bytes, i);
      expect(big.length).toBeGreaterThanOrEqual(4096);
      const jobId = randomUUID();
      const r = await print(jobId, big);
      expect(r.status).toBe(200);
      expect(r.json?.['jobId']).toBe(jobId);
      expect(r.json?.['status']).toBe('uncertain');
      expect(r.json?.['duplicate']).toBe(false);
    });
  });

  describe('request validation', () => {
    it('non-private printer host: 400 printer_not_private', async () => {
      const r = await call('POST', '/v1/print', {
        body: printBody(randomUUID(), bytes, '8.8.8.8', 9100),
      });
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ error: 'printer_not_private' });
    });

    it('invalid body: 400 invalid_request', async () => {
      const bad = await call('POST', '/v1/print', { body: '{"jobId":"x"}' });
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ error: 'invalid_request' });
      const notJson = await call('POST', '/v1/print', { body: 'not json' });
      expect(notJson.status).toBe(400);
      expect(notJson.json).toEqual({ error: 'invalid_request' });
    });

    it('500 KiB body: 413 payload_too_large', async () => {
      const big = JSON.stringify({ pad: 'a'.repeat(500 * 1024) });
      expect(big.length).toBeGreaterThan(MAX_BODY_BYTES);
      const r = await call('POST', '/v1/print', { body: big });
      expect(r.status).toBe(413);
      expect(r.json).toEqual({ error: 'payload_too_large' });
    });
  });

  describe('printer-status', () => {
    const status = () =>
      call('POST', '/v1/printer-status', {
        body: JSON.stringify({ printer: { host: printerHost, port: sim.port } }),
      });

    it('ok', async () => {
      const r = await status();
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ ok: true });
    });

    it('paper_out', async () => {
      await mode('paper_out');
      const r = await status();
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ ok: false, fault: 'paper_out' });
    });
  });
});
