import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  bp,
  buildInvoice,
  centavos,
  makeEvent,
  printDocFor,
  renderBytes,
  renderText,
} from '@pos-base/core';
import type { JournalEvent, PrintDoc, PrinterRecord } from '@pos-base/core';
import { KNOWN_EVENT, sampleMaster, sealAll } from '@pos-base/core/testing';
import { decodeEscPos, startPrinterSim } from '@pos-base/escpos-transport/test-support';
import type { PrinterSim } from '@pos-base/escpos-transport/test-support';
import { queryStatus, sendRaw } from '@pos-base/escpos-transport';
import { chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { PRINT_KICK_DEADLINE_MS } from '../contract/index.js';
import { PrintQueue, SourceNotSyncedError } from '../src/print/queue.js';
import type { PrintQueueDeps } from '../src/print/queue.js';
import { makeReprintDoc } from '../src/print/reprint.js';
import { renderJob } from '../src/print/render.js';
import { registerPrintRoutes } from '../src/api/routes/print.js';
import '../src/api/till-request.js';

const ctxFor = (events: JournalEvent[]) => ({
  master: sampleMaster(),
  invoiceById: (id: string) => {
    for (const e of events)
      if (e.type === 'sale.completed' && e.payload.invoice.id === id) return e.payload.invoice;
    return undefined;
  },
});

const insertEvent = (f: FreshDb, e: JournalEvent): void => {
  f.db
    .prepare(
      `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
         occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'till')`,
    )
    .run(
      e.eventId,
      e.businessId,
      e.storeId,
      e.tillId,
      e.seq,
      e.type,
      e.businessDate,
      e.occurredAt,
      e.actorId,
      e.training ? 1 : 0,
      e.schemaVersion,
      e.prevHash,
      e.hash,
      JSON.stringify(e),
      '2026-12-05T00:00:00Z',
    );
};

let f: FreshDb;
let sim: PrinterSim;
let queue: PrintQueue | undefined;
let sends = 0;
const events = chainFor('till-1', 2);
const sale = events[0] as JournalEvent;
const jobDoc = (): PrintDoc => printDocFor(sale, ctxFor(events), { reprint: false });
const invoiceNo = (): string =>
  sale.type === 'sale.completed' ? sale.payload.invoice.documentNo : '';

const printer = (): PrinterRecord => ({
  id: 'printer-1',
  name: 'Receipt',
  host: '127.0.0.1',
  port: sim.port,
  width: 48,
});
const uuid = (): string => crypto.randomUUID();

const makeQueue = (over: Partial<PrintQueueDeps> = {}): PrintQueue => {
  queue = new PrintQueue(f.db, {
    send: (t, b) => {
      sends++;
      return sendRaw(t, b, { writeTimeoutMs: 300 });
    },
    status: (t) => queryStatus(t, { timeoutMs: 200 }),
    printerFor: () => printer(),
    reprintDoc: makeReprintDoc(f.db, () => sampleMaster()),
    now: () => new Date(),
    pollMs: 20,
    retryBaseMs: 10,
    rand: () => 0.5,
    ...over,
  });
  return queue;
};
const state = (q: PrintQueue, id: string) => q.get(id)?.state;

beforeEach(async () => {
  f = freshDb();
  sim = await startPrinterSim();
  sends = 0;
});
afterEach(async () => {
  await queue?.stop();
  queue = undefined;
  await sim.close();
  f.cleanup();
});

describe('PrintQueue', () => {
  it('prints one job exactly once with the invoice number', async () => {
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    expect(
      q.enqueue({ jobId, sourceEventId: sale.eventId, doc: jobDoc(), kickDrawer: false }, 'till-1')
        .state,
    ).toBe('queued');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
    expect(sim.jobs()).toHaveLength(1);
    expect(sim.text()[0]).toContain(invoiceNo());
  });

  it('is idempotent on jobId', async () => {
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    const req = { jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false };
    q.enqueue(req, 'till-1');
    q.enqueue(req, 'till-1');
    q.enqueue(req, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
    expect(sim.jobs()).toHaveLength(1);
  });

  it('paper_out -> needs_attention, then ok -> printed once', async () => {
    await sim.setMode('paper_out');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() =>
      expect(q.get(jobId)).toEqual({
        jobId,
        state: 'needs_attention',
        fault: 'paper_out',
        kicked: false,
      }),
    );
    expect(sim.jobs()).toHaveLength(0);
    await sim.setMode('ok');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
    expect(sim.jobs()).toHaveLength(1);
    expect(q.get(jobId)).toEqual({ jobId, state: 'printed', kicked: false });
  });

  it('drop_mid_job -> uncertain and never retried', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    await new Promise((r) => setTimeout(r, 150));
    expect(sends).toBe(1);
    expect(state(q, jobId)).toBe('uncertain');
  });

  it('restart with a sending row -> uncertain', () => {
    const q = makeQueue();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    f.db.prepare("UPDATE print_jobs SET state='sending' WHERE job_id=?").run(jobId);
    const q2 = makeQueue();
    q2.recoverAfterRestart();
    expect(q2.get(jobId)).toEqual({ jobId, state: 'uncertain', kicked: false });
  });

  it('resolve(reprint) prints a REPRINT built from the journal', async () => {
    insertEvent(f, sale);
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: sale.eventId, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    await sim.setMode('ok');
    q.resolve(jobId, 'reprint', 'user-2001');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
    const texts = sim.text();
    expect(texts[texts.length - 1]).toContain('REPRINT');
    expect(texts[texts.length - 1]).toContain(invoiceNo());
  });

  it("reprint from the journal prints the sale-time rates, not the till's current master rates", () => {
    const master = sampleMaster();
    const invoice = buildInvoice({
      master,
      cart: {
        cartId: 'c1',
        salesCategoryId: 'cat-dine-in',
        diners: 2,
        lines: [{ lineId: 'L0', pluId: 'plu-adobo', qty: 2 }],
      },
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(100000) }],
      id: 'till-1-inv-rates',
      serialNo: 1,
      businessDate: '2026-12-05',
      issuedAt: '2026-12-05T12:00:00.000+08:00',
      cashierId: 'user-1001',
      training: false,
    });
    const iso = '2026-12-05T12:00:00.000+08:00';
    const [saleEv] = sealAll([
      makeEvent(
        'sale.completed',
        { invoice },
        {
          eventId: crypto.randomUUID() as JournalEvent['eventId'],
          businessId: invoice.businessId,
          storeId: invoice.storeId,
          tillId: 'till-1' as JournalEvent['tillId'],
          occurredAt: iso as JournalEvent['occurredAt'],
          businessDate: '2026-12-05' as JournalEvent['businessDate'],
          actorId: KNOWN_EVENT.actorId,
          training: false,
        },
      ),
    ]) as [JournalEvent];
    insertEvent(f, saleEv);
    const changed = {
      ...master,
      taxSettings: { ...master.taxSettings, vatRateBp: bp(1000) },
      salesCategories: master.salesCategories.map((c) =>
        c.id === 'cat-dine-in' ? { ...c, serviceChargeBp: bp(500) } : c,
      ),
    };
    const doc = makeReprintDoc(f.db, () => changed)(saleEv.eventId);
    const out = renderText(doc, { width: 48 }).join('\n');
    expect(out).toContain('REPRINT');
    expect(out).toContain('Service Charge 10%');
    expect(out).toContain('VAT Amount (12%)');
    expect(out).not.toMatch(/Service Charge 5%|VAT Amount \(10%\)/);
  });

  it('resolve(reprint) with unsynced source throws SourceNotSyncedError; mark_done prints nothing', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: sale.eventId, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    expect(() => q.resolve(jobId, 'reprint', 'user-2001')).toThrow(SourceNotSyncedError);
    q.resolve(jobId, 'mark_done', 'user-2001');
    expect(state(q, jobId)).toBe('printed');
    const row = f.db.prepare('SELECT resolved_by FROM print_jobs WHERE job_id=?').get(jobId);
    expect(row).toEqual({ resolved_by: 'user-2001' });
  });

  it('resolve(not_printed) closes an uncertain job as failed: no reprint, no drawer kick', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: sale.eventId, doc: jobDoc(), kickDrawer: true }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    const sentBefore = sim.jobs().length;
    q.resolve(jobId, 'not_printed', 'user-2001');
    expect(state(q, jobId)).toBe('failed');
    expect(
      f.db.prepare('SELECT resolved_by, kick_drawer FROM print_jobs WHERE job_id=?').get(jobId),
    ).toEqual({
      resolved_by: 'user-2001',
      kick_drawer: 0,
    });
    q.resolve(jobId, 'not_printed', 'user-2001'); // a lost reply can be retried
    await new Promise((r) => setTimeout(r, 50));
    expect(state(q, jobId)).toBe('failed');
    expect(sim.jobs().length).toBe(sentBefore);
  });

  it('refuse 3x then ok -> printed once', async () => {
    await sim.setMode('refuse');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(sends).toBeGreaterThanOrEqual(3), { timeout: 5000 });
    expect(['queued', 'sending']).toContain(state(q, jobId));
    expect(sim.jobs()).toHaveLength(0);
    await sim.setMode('ok');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'), { timeout: 5000 });
    expect(sim.jobs()).toHaveLength(1);
  });

  describe('drawer kick deadline (the till stops waiting after PRINT_KICK_DEADLINE_MS)', () => {
    const drawerOps = (i: number): number =>
      decodeEscPos(sim.jobs()[i] as Uint8Array).filter((o) => o.op === 'drawer').length;
    // The till builds its doc with the drawer block already in it AND sends kickDrawer: true.
    const kickDoc = (): PrintDoc => [...jobDoc(), { kind: 'drawer' }];

    it('an attempt that starts after the deadline prints the document without the kick', async () => {
      await sim.setMode('refuse');
      let offsetMs = 0;
      const q = makeQueue({ now: () => new Date(Date.now() + offsetMs) });
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: null, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(sends).toBeGreaterThan(0));
      offsetMs = PRINT_KICK_DEADLINE_MS + 1000; // the till has long since given up
      await sim.setMode('ok');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
      expect(sim.jobs()).toHaveLength(1);
      expect(sim.text()[0]).toContain(invoiceNo());
      expect(drawerOps(0)).toBe(0);
      expect(f.db.prepare('SELECT kick_drawer FROM print_jobs WHERE job_id=?').get(jobId)).toEqual({
        kick_drawer: 0,
      });
      expect(q.get(jobId)?.kicked).toBe(false); // the till must not journal an open for this
    });

    it('an attempt that starts before the deadline still kicks (once)', async () => {
      await sim.setMode('refuse');
      let offsetMs = 0;
      const q = makeQueue({ now: () => new Date(Date.now() + offsetMs) });
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: null, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(sends).toBeGreaterThan(0));
      offsetMs = PRINT_KICK_DEADLINE_MS - 5000;
      await sim.setMode('ok');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
      expect(drawerOps(0)).toBe(1);
      expect(q.get(jobId)?.kicked).toBe(true);
    });

    it('reports kicked false for a job without a kick, and for a kicked job still queued', async () => {
      const q = makeQueue();
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
      expect(q.get(jobId)?.kicked).toBe(false);
      const idle = makeQueue(); // never started: stays queued
      const queued = idle.enqueue(
        { jobId: uuid(), sourceEventId: null, doc: kickDoc(), kickDrawer: true },
        'till-1',
      );
      expect(queued.kicked).toBe(false);
    });

    it('an uncertain job whose whole write went out with the kick reports kicked true', async () => {
      await sim.setMode('drop_mid_job');
      const q = makeQueue();
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: null, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
      expect(q.get(jobId)?.kicked).toBe(true);
    });

    it('an uncertain job cut off mid-write reports kicked false, and "mark done" does not change it', async () => {
      const q = makeQueue({
        send: (_t, b) =>
          Promise.resolve({ ok: false, fault: 'unknown', bytesWritten: b.length - 1 }) as never,
      });
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: null, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
      expect(q.get(jobId)?.kicked).toBe(false);
      q.resolve(jobId, 'mark_done', 'user-2001');
      expect(state(q, jobId)).toBe('printed');
      expect(q.get(jobId)?.kicked).toBe(false);
    });

    it('a supervisor reprint never sets kicked', async () => {
      insertEvent(f, sale);
      await sim.setMode('drop_mid_job');
      const q = makeQueue();
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: sale.eventId, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
      await sim.setMode('ok');
      q.resolve(jobId, 'reprint', 'user-2001');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
      expect(q.get(jobId)?.kicked).toBe(false);
    });

    it('a late resolve(reprint) never kicks', async () => {
      insertEvent(f, sale);
      await sim.setMode('drop_mid_job');
      let offsetMs = 0;
      const q = makeQueue({ now: () => new Date(Date.now() + offsetMs) });
      q.start();
      const jobId = uuid();
      q.enqueue({ jobId, sourceEventId: sale.eventId, doc: kickDoc(), kickDrawer: true }, 'till-1');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
      offsetMs = PRINT_KICK_DEADLINE_MS * 10;
      await sim.setMode('ok');
      q.resolve(jobId, 'reprint', 'user-2001');
      await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
      const last = sim.jobs().length - 1;
      expect(drawerOps(last)).toBe(0);
    });
  });

  it('refuse past maxRetryMs -> failed', async () => {
    await sim.setMode('refuse');
    const q = makeQueue({ maxRetryMs: 50 });
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() =>
      expect(q.get(jobId)).toEqual({ jobId, state: 'failed', fault: 'offline', kicked: false }),
    );
  });

  it('blackhole -> uncertain after write timeout', async () => {
    await sim.setMode('blackhole');
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(
      () =>
        expect(q.get(jobId)).toEqual({
          jobId,
          state: 'uncertain',
          fault: 'timeout',
          kicked: false,
        }),
      { timeout: 3000 },
    );
    expect(sends).toBe(1);
  });

  it('drawer-only doc decodes to a single drawer op', async () => {
    const q = makeQueue();
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: [], kickDrawer: true }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('printed'));
    // init (ESC @) and one setup command are renderer preamble, not printable output.
    const ops = decodeEscPos(sim.jobs()[0] as Uint8Array)
      .map((o) => o.op)
      .filter((o) => o !== 'init' && o !== 'other');
    expect(ops).toEqual(['drawer']);
  });

  it('till without a printer -> needs_attention (unknown), nothing sent', async () => {
    const q = makeQueue({ printerFor: () => undefined });
    q.start();
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() =>
      expect(q.get(jobId)).toEqual({
        jobId,
        state: 'needs_attention',
        fault: 'unknown',
        kicked: false,
      }),
    );
    expect(sim.jobs()).toHaveLength(0);
  });
});

describe('render parity', () => {
  it('hub bytes equal core renderBytes for the same PrintDoc', () => {
    const doc = jobDoc();
    expect(renderJob(doc, false, 48)).toEqual(renderBytes(doc, { width: 48 }));
    expect(renderJob(doc, true, 42)).toEqual(
      renderBytes([...doc, { kind: 'drawer' }], { width: 42 }),
    );
  });

  it('kicks the drawer once when the till already put the drawer block in the doc', () => {
    // The till builds the doc with core printDocFor({ kickDrawer: true }) AND sends kickDrawer: true.
    const withKick: PrintDoc = [...jobDoc(), { kind: 'drawer' }];
    const bytes = renderJob(withKick, true, 48);
    expect(decodeEscPos(bytes).filter((o) => o.op === 'drawer')).toHaveLength(1);
    expect(bytes).toEqual(renderBytes(withKick, { width: 48 }));
  });
});

describe('print routes', () => {
  let app: FastifyInstance;
  beforeEach(() => {
    app = Fastify();
  });
  afterEach(async () => {
    await app.close();
  });
  const wire = (q: PrintQueue): void => {
    registerPrintRoutes(app, {
      queue: q,
      requireTill: async (req) => {
        const t = req.headers['x-till'];
        if (typeof t === 'string')
          req.till = { tillId: t, storeId: 'store-1', businessId: 'biz-1' };
      },
      verifySupervisorPin: async (_u, pin) => pin === '1470',
    });
  };

  it('POST returns 202, GET reflects state, other till gets 404, bad body 400', async () => {
    const q = makeQueue();
    q.start();
    wire(q);
    const jobId = uuid();
    const post = await app.inject({
      method: 'POST',
      url: '/v1/print',
      headers: { 'x-till': 'till-1' },
      payload: { jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false },
    });
    expect(post.statusCode).toBe(202);
    expect(post.json().jobId).toBe(jobId);
    await vi.waitFor(async () => {
      const g = await app.inject({
        method: 'GET',
        url: `/v1/print/${jobId}`,
        headers: { 'x-till': 'till-1' },
      });
      expect(g.statusCode).toBe(200);
      expect(g.json()).toEqual({ jobId, state: 'printed', kicked: false });
    });
    const other = await app.inject({
      method: 'GET',
      url: `/v1/print/${jobId}`,
      headers: { 'x-till': 'till-2' },
    });
    expect(other.statusCode).toBe(404);
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/print',
      headers: { 'x-till': 'till-1' },
      payload: { jobId: 'nope' },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('resolve: wrong PIN 403, not_reprintable 409, mark_done 200', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    wire(q);
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    const url = `/v1/print/${jobId}/resolve`;
    const h = { 'x-till': 'till-1' };
    const wrong = await app.inject({
      method: 'POST',
      url,
      headers: h,
      payload: { action: 'mark_done', supervisorId: 'user-2001', supervisorPin: '0000' },
    });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual({ error: 'supervisor_pin_invalid' });
    const rep = await app.inject({
      method: 'POST',
      url,
      headers: h,
      payload: { action: 'reprint', supervisorId: 'user-2001', supervisorPin: '1470' },
    });
    expect(rep.statusCode).toBe(409);
    expect(rep.json()).toEqual({ error: 'not_reprintable' });
    const ok = await app.inject({
      method: 'POST',
      url,
      headers: h,
      payload: { action: 'mark_done', supervisorId: 'user-2001', supervisorPin: '1470' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toBe('printed');
  });

  it('resolve not_printed: wrong PIN 403, uncertain -> failed 200, a printed job 409', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    wire(q);
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: null, doc: jobDoc(), kickDrawer: true }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    const url = `/v1/print/${jobId}/resolve`;
    const h = { 'x-till': 'till-1' };
    const post = (supervisorPin: string, u = url) =>
      app.inject({
        method: 'POST',
        url: u,
        headers: h,
        payload: { action: 'not_printed', supervisorId: 'user-2001', supervisorPin },
      });
    expect((await post('0000')).statusCode).toBe(403);
    expect(state(q, jobId)).toBe('uncertain');
    const ok = await post('1470');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toBe('failed');
    // A job that really printed cannot be closed as "not printed".
    await sim.setMode('ok');
    const printedId = uuid();
    q.enqueue(
      { jobId: printedId, sourceEventId: null, doc: jobDoc(), kickDrawer: false },
      'till-1',
    );
    await vi.waitFor(() => expect(state(q, printedId)).toBe('printed'));
    const bad = await post('1470', `/v1/print/${printedId}/resolve`);
    expect(bad.statusCode).toBe(409);
    expect(bad.json()).toEqual({ error: 'not_resolvable' });
  });

  it('resolve reprint with unsynced source -> 409 source_not_synced', async () => {
    await sim.setMode('drop_mid_job');
    const q = makeQueue();
    q.start();
    wire(q);
    const jobId = uuid();
    q.enqueue({ jobId, sourceEventId: sale.eventId, doc: jobDoc(), kickDrawer: false }, 'till-1');
    await vi.waitFor(() => expect(state(q, jobId)).toBe('uncertain'));
    const r = await app.inject({
      method: 'POST',
      url: `/v1/print/${jobId}/resolve`,
      headers: { 'x-till': 'till-1' },
      payload: { action: 'reprint', supervisorId: 'user-2001', supervisorPin: '1470' },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'source_not_synced' });
  });
});
