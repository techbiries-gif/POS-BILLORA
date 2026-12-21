import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { verifyChain } from '@pos-base/core';
import type { JournalEvent } from '@pos-base/core';
import { startPrinterSim } from '@pos-base/escpos-transport/test-support';
import { openDb } from '../src/db/open.js';
import { chainFor } from '../test-support/fixtures.js';

const HUB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHILD = path.join(HUB_DIR, 'test-support', 'ingest-child.ts');
const CODE = '7K3M-9QXA';
const CYCLES = 25;
const SEED = 20261207;

/** Small seeded PRNG so a failing run can be replayed. */
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

interface Child {
  proc: ChildProcess;
  port: number;
  exited: Promise<void>;
}

const live = new Set<ChildProcess>();
const dirs: string[] = [];

const spawnChild = (env: Record<string, string>): Promise<Child> =>
  new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--import', 'tsx', CHILD], {
      cwd: HUB_DIR,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    live.add(proc);
    const exited = new Promise<void>((r) => proc.once('exit', () => r()));
    void exited.then(() => live.delete(proc));
    let out = '';
    let err = '';
    proc.stderr?.on('data', (d: Buffer) => (err += d.toString()));
    proc.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /READY (\d+)/.exec(out);
      if (m?.[1]) resolve({ proc, port: Number(m[1]), exited });
    });
    proc.once('exit', (code) => reject(new Error(`child exited early (${code}): ${err}`)));
  });

const sigkill = async (c: Child): Promise<void> => {
  c.proc.kill('SIGKILL');
  await c.exited;
};

afterAll(() => {
  for (const p of live) p.kill('SIGKILL');
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const mkdir = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-durability-'));
  dirs.push(d);
  return d;
};

const call = async (
  port: number,
  method: string,
  url: string,
  token: string | undefined,
  body?: unknown,
): Promise<{ status: number; json: unknown }> => {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: {
      connection: 'close',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as unknown };
};

const pair = async (port: number): Promise<string> => {
  const r = await call(port, 'POST', '/v1/pair', undefined, {
    pairingCode: CODE,
    deviceLabel: 'durability',
  });
  expect(r.status).toBe(200);
  return (r.json as { tillToken: string }).tillToken;
};

const baseEnv = (dir: string, printerPort: number, extra: Record<string, string> = {}) => ({
  CHILD_DATA_DIR: dir,
  CHILD_PAIR_CODE: CODE,
  CHILD_PRINTER_HOST: '127.0.0.1',
  CHILD_PRINTER_PORT: String(printerPort),
  ...extra,
});

describe.skipIf(!process.env.POS_HUB_SLOW)('@slow durability', () => {
  it(`survives ${CYCLES} SIGKILL cycles with zero lost acknowledged events`, async () => {
    const started = Date.now();
    const rand = mulberry32(SEED);
    const dir = mkdir();
    const chain = chainFor('till-1', 12_000);
    const sent = new Set<string>();
    const acked = new Set<string>();
    // Events of batches whose response was lost to the kill: stored or not, outcome unknown.
    const inFlight = new Set<string>();
    let token = '';
    let killedMidRequest = 0;

    for (let cycle = 1; cycle <= CYCLES; cycle++) {
      const child = await spawnChild(baseEnv(dir, 1));
      if (cycle === 1) token = await pair(child.port);
      const cur = await call(child.port, 'GET', '/v1/tills/me/cursor', token);
      expect(cur.status).toBe(200);
      // The till rule: resend everything above hubContiguousSeq.
      let next = (cur.json as { hubContiguousSeq: number }).hubContiguousSeq;

      let killed = false;
      const delay = 5 + Math.floor(rand() * 146);
      const killer = setTimeout(() => {
        killed = true;
        child.proc.kill('SIGKILL');
      }, delay);

      while (!killed && next < chain.length) {
        const size = 1 + Math.floor(rand() * 20);
        const batch = chain.slice(next, next + size);
        for (const e of batch) sent.add(e.eventId);
        let res: { status: number; json: unknown };
        try {
          res = await call(child.port, 'POST', '/v1/events', token, { events: batch });
        } catch {
          killedMidRequest++;
          for (const e of batch) inFlight.add(e.eventId);
          break; // connection reset by the kill: outcome unknown, resend after restart
        }
        expect(res.status).toBe(200);
        const results = (res.json as { results: { eventId: string }[] }).results;
        for (const r of results) acked.add(r.eventId);
        next += batch.length;
      }
      clearTimeout(killer);
      child.proc.kill('SIGKILL');
      await child.exited;

      // Parent opens the database after the unclean shutdown: WAL recovery + quick_check.
      const db = openDb(path.join(dir, 'hub.sqlite'));
      try {
        const rows = db
          .prepare('SELECT event_id, seq, body FROM events WHERE till_id = ? ORDER BY seq')
          .all('till-1') as { event_id: string; seq: number; body: string }[];
        const stored = new Set(rows.map((r) => r.event_id));
        for (const id of acked) {
          expect(stored.has(id), `cycle ${cycle}: acknowledged ${id} was lost`).toBe(true);
        }
        for (const id of stored) {
          expect(sent.has(id), `cycle ${cycle}: stored ${id} was never sent`).toBe(true);
        }
        const events = rows.map((r) => JSON.parse(r.body) as JournalEvent);
        expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
        expect(verifyChain(events), `cycle ${cycle}: chain`).toEqual({ ok: true });
        // stored = acknowledged ∪ (some of) the in-flight-but-unacked batches. After a restart
        // the till resumes above hubContiguousSeq, so a stored in-flight event is never re-acked.
        for (const id of stored) {
          expect(
            acked.has(id) || inFlight.has(id),
            `cycle ${cycle}: ${id} stored, never acked or in flight`,
          ).toBe(true);
        }
      } finally {
        db.close();
      }
    }

    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(
      `durability: ${CYCLES} cycles, ${acked.size} acknowledged events, ${killedMidRequest} kills mid-request, ${secs}s`,
    );
    expect(acked.size).toBeGreaterThan(0);
  }, 180_000);

  it('a print job killed while sending comes back uncertain after restart', async () => {
    const sim = await startPrinterSim({ mode: 'blackhole' });
    const dir = mkdir();
    try {
      const env = baseEnv(dir, sim.port, {
        CHILD_WRITE_TIMEOUT_MS: '600000',
        CHILD_SKIP_STATUS: '1',
      });
      const first = await spawnChild(env);
      const token = await pair(first.port);
      const jobId = crypto.randomUUID();
      const post = await call(first.port, 'POST', '/v1/print', token, {
        jobId,
        sourceEventId: null,
        doc: [{ kind: 'text', text: 'durability' }, { kind: 'cut' }],
        kickDrawer: false,
      });
      expect(post.status).toBe(202);

      let state = '';
      for (let i = 0; i < 100 && state !== 'sending'; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const g = await call(first.port, 'GET', `/v1/print/${jobId}`, token);
        state = (g.json as { state: string }).state;
      }
      expect(state).toBe('sending');
      await sigkill(first);

      const second = await spawnChild(env);
      const g = await call(second.port, 'GET', `/v1/print/${jobId}`, token);
      expect(g.status).toBe(200);
      expect((g.json as { state: string }).state).toBe('uncertain');
      await sigkill(second);
    } finally {
      await sim.close();
    }
  }, 60_000);
});
