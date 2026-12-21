import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  buildInvoice,
  centavos,
  computeXReading,
  computeZReading,
  makeEvent,
  printDocFor,
  renderJournalText,
  sealEvent,
} from '@pos-base/core';
import type { Invoice, JournalEvent, UnsealedEvent } from '@pos-base/core';
import { fixedClock, sampleCarts, sampleMaster, sampleStoreMaster } from '@pos-base/core/testing';
import { freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';
import { saveStoreMaster } from '../src/master/store.js';
import { verifySupervisorPin } from '../src/pairing/tills.js';
import { PrintQueue } from '../src/print/queue.js';
import { registerReportRoutes } from '../src/api/routes/reports.js';
import { renderEj } from '../src/reports/ej.js';

const SUP = { 'x-supervisor': 'user-2001:1470' };
const JOB = '0190a5d0-0000-7000-8000-000000000001';

let f: FreshDb;
let app: FastifyInstance;
let queue: PrintQueue;

const insert = (e: JournalEvent): void => {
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

interface Day {
  live: JournalEvent[]; // everything before the Z
  all: JournalEvent[]; // live + reading.z
  inv: Invoice[];
}

/** A realistic day built with core: sales, void, refund, line void, training session, then a Z. */
const buildDay = (): Day => {
  const master = sampleMaster();
  const carts = sampleCarts();
  const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
  let n = 0;
  const env = (training = false) => ({
    eventId: `ev-${String((n += 1))}`,
    businessId: 'biz-1',
    storeId: 'store-1',
    tillId: 'till-1',
    occurredAt: clock(),
    businessDate: '2026-12-05',
    actorId: 'user-1001',
    training,
  });
  const sale = (id: string, serialNo: number, cart: typeof carts.dineInAdoboRice, tr = false) =>
    buildInvoice({
      cart,
      master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(200000) }],
      id,
      serialNo,
      businessDate: '2026-12-05',
      issuedAt: '2026-12-05T12:00:00.000+08:00',
      cashierId: 'user-1001',
      training: tr,
    });
  const inv1 = sale('inv-1', 1, carts.dineInAdoboRice);
  const inv2 = sale('inv-2', 2, carts.takeOutAdoboRice);
  const trInv = sale('inv-t1', 1, carts.dineInAdoboRice, true);
  const sup = 'user-2001' as never;
  const unsealed: UnsealedEvent[] = [
    makeEvent(
      'till.initialized',
      {
        gtCarriedForward: centavos(0),
        zCounterCarriedForward: 0,
        gtResetCounter: 0,
        nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
      },
      env(),
    ),
    makeEvent('shift.opened', { shiftId: 'sh-1', openingFloat: centavos(200000) }, env()),
    makeEvent('sale.completed', { invoice: inv1 }, env()),
    makeEvent('sale.completed', { invoice: inv2 }, env()),
    makeEvent(
      'line.voided',
      {
        cartId: 'c9',
        line: inv1.lines[0] as Invoice['lines'][number],
        reasonId: 'void-customer-changed',
        supervisorId: sup,
      },
      env(),
    ),
    makeEvent(
      'invoice.voided',
      {
        invoiceId: inv2.id,
        invoiceDocumentNo: inv2.documentNo,
        slipNo: 1,
        slipDocumentNo: '0000000001',
        reasonId: 'void-customer-changed',
        supervisorId: sup,
        reversed: inv2.totals,
        payments: inv2.payments,
      },
      env(),
    ),
    makeEvent(
      'refund.issued',
      {
        originalInvoiceId: inv1.id,
        originalDocumentNo: inv1.documentNo,
        slipNo: 1,
        slipDocumentNo: '0000000002',
        reasonId: 'void-damaged',
        supervisorId: sup,
        lines: [{ lineId: 'L1', qty: 1 }],
        refunded: inv2.totals,
        payments: inv2.payments,
      },
      env(),
    ),
    makeEvent('training.started', { supervisorId: sup }, env(true)),
    makeEvent('sale.completed', { invoice: trInv }, env(true)),
    makeEvent(
      'invoice.voided',
      {
        invoiceId: trInv.id,
        invoiceDocumentNo: trInv.documentNo,
        slipNo: 1,
        slipDocumentNo: 'T-000001',
        reasonId: 'void-damaged',
        supervisorId: sup,
        reversed: trInv.totals,
        payments: trInv.payments,
      },
      env(true),
    ),
    makeEvent('training.ended', { supervisorId: sup }, env(true)),
  ];
  const live: JournalEvent[] = [];
  for (const u of unsealed) live.push(sealEvent(live[live.length - 1] ?? null, u));
  const last = live[live.length - 1] as JournalEvent;
  const zEnv = env();
  const reading = computeZReading(live, { businessDate: '2026-12-05', to: zEnv.occurredAt });
  const z = sealEvent(last, makeEvent('reading.z', { reading }, zEnv));
  return { live, all: [...live, z], inv: [inv1, inv2] };
};

const get = async (url: string, headers: Record<string, string> = SUP) =>
  app.inject({ method: 'GET', url, headers });

beforeEach(async () => {
  f = freshDb();
  saveStoreMaster(f.db, sampleStoreMaster(), new Date('2026-12-05T00:00:00Z'));
  queue = new PrintQueue(f.db, {
    send: (async () => ({ ok: true })) as never,
    status: (async () => ({ ok: true })) as never,
    printerFor: () => undefined,
    reprintDoc: () => [],
    now: () => new Date('2026-12-05T08:00:00Z'),
  });
  app = Fastify();
  registerReportRoutes(app, {
    db: f.db,
    now: () => new Date('2026-12-06T00:00:00Z'),
    queue,
    verifySupervisorPin: (u, p) => verifySupervisorPin(f.db, u, p),
  });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  f.cleanup();
});

describe('auth', () => {
  it('401 without a well-formed header, 403 with a wrong PIN', async () => {
    const url = '/v1/reports/voids?from=2026-12-05&to=2026-12-05';
    expect((await get(url, {})).statusCode).toBe(401);
    expect((await get(url, { 'x-supervisor': 'nocolon' })).statusCode).toBe(401);
    const bad = await get(url, { 'x-supervisor': 'user-2001:0000' });
    expect(bad.statusCode).toBe(403);
    expect(bad.json()).toEqual({ error: 'supervisor_pin_invalid' });
    expect((await get(url, { 'x-supervisor': 'user-1001:2580' })).statusCode).toBe(403);
  });
});

describe('readings', () => {
  it('Z re-computed from the journal equals the stored reading.z (both counters)', async () => {
    const day = buildDay();
    day.all.forEach(insert);
    const stored = day.all[day.all.length - 1] as JournalEvent;
    if (stored.type !== 'reading.z') throw new Error('fixture');
    const res = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-05&kind=z');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.kind).toBe('z');
    expect(body.matches).toBe(true);
    expect(body.reading).toEqual(JSON.parse(JSON.stringify(stored.payload.reading)));
    expect(body.stored).toEqual(body.reading);
    expect(body.reading.zCounter).toBe(1);
    expect(body.reading.gtResetCounter).toBe(0);
  });

  it('reports matches=false when the stored reading differs', async () => {
    const day = buildDay();
    day.live.forEach(insert);
    const last = day.live[day.live.length - 1] as JournalEvent;
    const real = day.all[day.all.length - 1] as JournalEvent;
    if (real.type !== 'reading.z') throw new Error('fixture');
    const wrong = { ...real.payload.reading, zCounter: 7 };
    const env = {
      eventId: real.eventId,
      businessId: real.businessId,
      storeId: real.storeId,
      tillId: real.tillId,
      occurredAt: real.occurredAt,
      businessDate: real.businessDate,
      actorId: real.actorId,
      training: real.training,
    };
    insert(sealEvent(last, makeEvent('reading.z', { reading: wrong }, env)));
    const res = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-05&kind=z');
    expect(res.json().matches).toBe(false);
  });

  it('previews a Z (stored null) when none exists, and excludes training from X', async () => {
    const day = buildDay();
    day.live.forEach(insert);
    const z = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-05&kind=z');
    expect(z.statusCode).toBe(200);
    expect(z.json().stored).toBeNull();
    const x = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-05&kind=x');
    expect(x.statusCode).toBe(200);
    const liveOnly = day.live.filter(
      (e) => !e.training && e.type !== 'training.started' && e.type !== 'training.ended',
    );
    const last = day.live[day.live.length - 1] as JournalEvent;
    const expected = computeXReading(liveOnly, { readingNo: 0, to: last.occurredAt });
    const body = x.json();
    expect(body.kind).toBe('x');
    // (the expected run never saw the training events, so only their count differs)
    const want = JSON.parse(JSON.stringify(expected.totals));
    want.counts.trainingEvents = body.reading.totals.counts.trainingEvents;
    expect(body.reading.totals.counts.trainingEvents).toBe(4);
    expect(body.reading.totals).toEqual(want);
    // the training invoice's gross is not in the X total
    expect(body.reading.totals.grossSales).toBe(
      day.inv.reduce((a, i) => a + (i.totals.grossSales as number), 0),
    );
  });

  it('a sale stamped later than its Z`s `to` (till clock stepped back) still counts in that Z', async () => {
    const day = buildDay();
    day.all.forEach(insert);
    const z1 = day.all[day.all.length - 1] as JournalEvent;
    if (z1.type !== 'reading.z') throw new Error('fixture');
    const master = sampleMaster();
    const inv = buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(200000) }],
      id: 'inv-late',
      serialNo: 3,
      businessDate: '2026-12-06',
      issuedAt: '2026-12-05T00:00:00.000+08:00',
      cashierId: 'user-1001',
      training: false,
    });
    const env = (id: string, occurredAt: string) => ({
      eventId: id,
      businessId: 'biz-1',
      storeId: 'store-1',
      tillId: 'till-1',
      occurredAt,
      businessDate: '2026-12-06',
      actorId: 'user-1001',
      training: false,
    });
    // Stamped after the next Z's `to` (clock stepped back before the Z), yet before it in the journal.
    const sale = sealEvent(
      z1,
      makeEvent(
        'sale.completed',
        { invoice: inv },
        env('ev-late', '2026-12-06T08:00:00.000+08:00'),
      ),
    );
    const upTo = [...day.all, sale];
    const r2 = computeZReading(upTo, {
      businessDate: '2026-12-06',
      to: '2026-12-06T07:00:00.000+08:00',
    });
    const z2 = sealEvent(
      sale,
      makeEvent('reading.z', { reading: r2 }, env('ev-z2', '2026-12-06T07:00:00.000+08:00')),
    );
    insert(sale);
    insert(z2);
    expect(r2.totals.counts.invoices).toBe(1);
    const res = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-06&kind=z');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.matches).toBe(true);
    expect(body.reading.totals.counts.invoices).toBe(1);
    expect(body.reading.totals.grossSales).toBe(inv.totals.grossSales);
  });

  it('a stored Z covers every event before it in the journal, whatever its business date', async () => {
    // A sale journaled before the Z but tagged with a later business date (clock ran ahead, then
    // was set back before the Z): the till's Z counts it by position, so the hub must too.
    const day = buildDay();
    const last = day.live[day.live.length - 1] as JournalEvent;
    const inv = buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master: sampleMaster(),
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(200000) }],
      id: 'inv-ahead',
      serialNo: 3,
      businessDate: '2026-12-06',
      issuedAt: '2026-12-06T09:00:00.000+08:00',
      cashierId: 'user-1001',
      training: false,
    });
    const env = (id: string, occurredAt: string, businessDate: string) => ({
      eventId: id,
      businessId: 'biz-1',
      storeId: 'store-1',
      tillId: 'till-1',
      occurredAt,
      businessDate,
      actorId: 'user-1001',
      training: false,
    });
    const ahead = sealEvent(
      last,
      makeEvent(
        'sale.completed',
        { invoice: inv },
        env('ev-ahead', '2026-12-06T09:00:00.000+08:00', '2026-12-06'),
      ),
    );
    const live = [...day.live, ahead];
    const reading = computeZReading(live, {
      businessDate: '2026-12-05',
      to: '2026-12-06T09:30:00.000+08:00',
    });
    const z = sealEvent(
      ahead,
      makeEvent(
        'reading.z',
        { reading },
        env('ev-z-ahead', '2026-12-06T09:30:00.000+08:00', '2026-12-05'),
      ),
    );
    [...live, z].forEach(insert);
    const res = await get('/v1/reports/reading?tillId=till-1&businessDate=2026-12-05&kind=z');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.reading.totals.counts.invoices).toBe(reading.totals.counts.invoices);
    expect(body.matches).toBe(true);
  });

  it('400 on bad query, 404 for an unknown till', async () => {
    expect((await get('/v1/reports/reading?tillId=till-1&kind=x')).statusCode).toBe(400);
    const r = await get('/v1/reports/reading?tillId=nope&businessDate=2026-12-05&kind=x');
    expect(r.statusCode).toBe(404);
  });
});

describe('electronic journal', () => {
  it('lists every event for the till and range in seq order, ending CHAIN OK', async () => {
    const day = buildDay();
    day.all.forEach(insert);
    const res = await get('/v1/reports/ej?tillId=till-1&from=2026-12-05&to=2026-12-05');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const lines = res.body.split('\n');
    expect(lines).toEqual(renderJournalText(day.all));
    const heads = lines.filter((l) => l.startsWith('#')).map((l) => Number(/^#(\d+)/.exec(l)?.[1]));
    expect(heads).toEqual(day.all.map((e) => e.seq));
    expect(lines.some((l) => l.includes('TRAINING'))).toBe(true);
    expect(lines[lines.length - 1]).toBe('CHAIN OK');
  });

  it('a range with no events is just CHAIN OK', async () => {
    buildDay().all.forEach(insert);
    const res = await get('/v1/reports/ej?tillId=till-1&from=2026-12-06&to=2026-12-07');
    expect(res.body).toBe('CHAIN OK');
  });

  it('flags a tampered event as CHAIN BROKEN AT <seq>', () => {
    const day = buildDay();
    const tampered = day.all.map((e) => ({ ...e })) as JournalEvent[];
    tampered[4] = { ...(tampered[4] as JournalEvent), actorId: 'someone-else' as never };
    const text = renderEj(tampered);
    expect(text.split('\n').pop()).toBe(`CHAIN BROKEN AT ${String(tampered[4]?.seq)}`);
  });
});

describe('void log', () => {
  it('lists live voids/refunds with supervisors and excludes training', async () => {
    const day = buildDay();
    day.all.forEach(insert);
    const res = await get('/v1/reports/voids?from=2026-12-05&to=2026-12-05');
    expect(res.statusCode).toBe(200);
    const { entries } = res.json() as { entries: Array<Record<string, unknown>> };
    expect(entries.map((e) => e['type'])).toEqual([
      'line.voided',
      'invoice.voided',
      'refund.issued',
    ]);
    expect(entries.every((e) => e['supervisorId'] === 'user-2001')).toBe(true);
    expect(entries.some((e) => e['slipDocumentNo'] === 'T-000001')).toBe(false);
    expect(entries[0]).toMatchObject({ tillId: 'till-1', documentNo: null, slipDocumentNo: null });
    expect(entries[1]).toMatchObject({
      documentNo: day.inv[1]?.documentNo,
      slipDocumentNo: '0000000001',
    });
    expect(entries[2]).toMatchObject({ documentNo: day.inv[0]?.documentNo });
  });
});

describe('reading print', () => {
  const post = (body: unknown, headers: Record<string, string> = SUP) =>
    app.inject({
      method: 'POST',
      url: '/v1/reports/reading/print',
      headers,
      payload: body as object,
    });

  it('queues the stored Z as a REPRINT document', async () => {
    const day = buildDay();
    day.all.forEach(insert);
    const z = day.all[day.all.length - 1] as JournalEvent;
    const res = await post({ tillId: 'till-1', businessDate: '2026-12-05', kind: 'z', jobId: JOB });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ jobId: JOB, state: 'queued' });
    const row = f.db
      .prepare('SELECT doc, source_event_id FROM print_jobs WHERE job_id = ?')
      .get(JOB) as { doc: string; source_event_id: string };
    expect(row.source_event_id).toBe(z.eventId);
    const expected = printDocFor(
      z,
      { master: sampleMaster(), invoiceById: () => undefined },
      { reprint: true },
    );
    expect(JSON.parse(row.doc)).toEqual(JSON.parse(JSON.stringify(expected)));
  });

  it('404 with no stored reading, 401 without supervisor', async () => {
    buildDay().live.forEach(insert);
    const body = { tillId: 'till-1', businessDate: '2026-12-05', kind: 'z', jobId: JOB };
    expect((await post(body)).statusCode).toBe(404);
    expect((await post(body, {})).statusCode).toBe(401);
  });
});
