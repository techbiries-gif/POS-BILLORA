import { describe, it, expect, beforeEach } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { computeRefund, type BasisPoints } from '@pos-base/core';
import {
  centavos,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type Invoice,
  type InvoiceId,
  type JournalEvent,
  type Payment,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { createCartStore, type CartStore } from '../../src/sale/cartStore';
import { completeSale } from '../../src/sale/completeSale';
import { refund, RefundRefused, type RefundDeps } from '../../src/sale/refund';
import type { PrintOptions } from '../../src/print/printer';

const ana = 'user-1001' as UserId;
const ben = 'user-2001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const master = sampleMaster();
const cash = (n: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(n),
});
const REASON = 'void-damaged';

let db: TillDb;
let journal: Journal;
let cart: CartStore;
let prints: [JournalEvent, PrintOptions | undefined][];
let supervisorCalls: string[];

const deps = (over: Partial<RefundDeps> = {}): RefundDeps => ({
  actorId: ana,
  journal,
  db,
  master,
  requireSupervisor: (r) => {
    supervisorCalls.push(r);
    return Promise.resolve({ supervisorId: ben });
  },
  printEvent: (e, o) => {
    prints.push([e, o]);
    return Promise.resolve('printed');
  },
  ...over,
});

const saleDeps = () => ({
  journal,
  cart,
  actorId: ana,
  now: () => NOW,
  gate: () => ({ ok: true as const, businessDate: '2026-12-07' as BusinessDate }),
  printEvent: () => Promise.resolve('printed' as const),
});

const sell = async (): Promise<Invoice> => {
  cart.addPlu('plu-adobo', 2);
  return completeSale([cash(100000)], saleDeps());
};
const sellSc = async (): Promise<Invoice> => {
  cart.setSalesCategory('cat-take-out');
  cart.addPlu('plu-open', 1, centavos(100000));
  cart.setScPwd({
    holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Lola' }],
    coverage: { mode: 'whole-bill' },
  });
  return completeSale([cash(100000)], saleDeps());
};
const whole = (inv: Invoice): Array<{ lineId: string; qty: number }> =>
  inv.lines.map((l) => ({ lineId: l.lineId, qty: l.qty }));
const due = (inv: Invoice, already: Record<string, number> = {}): number =>
  computeRefund(inv, whole(inv), already).totalDue;
const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  db = createTillDb(`refund-${uuidv7()}`);
  clearBlockingError();
  prints = [];
  supervisorCalls = [];
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => NOW,
    newEventId: () => uuidv7() as EventId,
  });
  await journal.load();
  let i = 0;
  cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
});

const refusedWith = async (p: Promise<unknown>): Promise<RefundRefused> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RefundRefused) return e;
    throw e;
  }
  throw new Error('expected a RefundRefused');
};

describe('refund', () => {
  it('refunds what the sale charged even after the owner zeroes the service charge', async () => {
    cart.setSalesCategory('cat-dine-in');
    cart.addPlu('plu-adobo', 2);
    cart.addPlu('plu-rice', 2);
    const inv = await completeSale([cash(100000)], saleDeps());
    expect(inv.totals.totalDue).toBe(65999);
    const changed = {
      ...master,
      taxSettings: { ...master.taxSettings, rounding: 'half-up' as const },
      salesCategories: master.salesCategories.map((c) => ({
        ...c,
        serviceChargeBp: 0 as BasisPoints,
      })),
    };
    const ev = await refund(inv.id, whole(inv), REASON, [cash(65999)], deps({ master: changed }));
    if (ev?.type !== 'refund.issued') throw new Error('expected refund.issued');
    expect(ev.payload.refunded).toEqual(inv.totals);
  });
  it('full refund of an SC sale hands back exactly core computeRefund (71428)', async () => {
    const inv = await sellSc();
    expect(inv.totals.totalDue).toBe(71428);
    const expected = computeRefund(inv, whole(inv), {});
    const ev = await refund(inv.id, whole(inv), REASON, [cash(expected.totalDue)], deps());
    if (ev?.type !== 'refund.issued') throw new Error('expected refund.issued');
    expect(ev.payload.refunded).toEqual(expected);
    expect(ev.payload.refunded.totalDue).toBe(71428);
    expect(ev.payload).toMatchObject({
      originalInvoiceId: inv.id,
      originalDocumentNo: inv.documentNo,
      slipNo: 1,
      reasonId: REASON,
      supervisorId: ben,
    });
    expect(supervisorCalls).toHaveLength(1);
    expect(prints).toHaveLength(1);
    expect(prints[0]?.[1]?.kickDrawer).toBe(true);
  });

  it('a second refund of the same line is refused (nothing left) before any supervisor', async () => {
    const inv = await sell();
    await refund(inv.id, whole(inv), REASON, [cash(due(inv))], deps());
    supervisorCalls = [];
    const err = await refusedWith(refund(inv.id, whole(inv), REASON, [cash(due(inv))], deps()));
    expect(err.code).toBe('REFUND_EXCEEDS_SOLD');
    expect(err.message).toContain('0 left');
    expect(supervisorCalls).toHaveLength(0);
  });

  it('partial refund, then the remainder; then no more', async () => {
    const inv = await sell();
    const line = inv.lines[0];
    if (line === undefined) throw new Error('no line');
    const one = [{ lineId: line.lineId, qty: 1 }];
    const t1 = computeRefund(inv, one, {});
    await refund(inv.id, one, REASON, [cash(t1.totalDue)], deps());
    const t2 = computeRefund(inv, one, { [line.lineId]: 1 });
    const ev = await refund(inv.id, one, REASON, [cash(t2.totalDue)], deps());
    expect(ev?.payload).toMatchObject({ slipNo: 2 });
    const err = await refusedWith(refund(inv.id, one, REASON, [cash(t2.totalDue)], deps()));
    expect(err.code).toBe('REFUND_EXCEEDS_SOLD');
  });

  it('refund slips are their own series, independent of invoice and void series', async () => {
    const a = await sell();
    const b = await sell();
    const e1 = await refund(a.id, whole(a), REASON, [cash(due(a))], deps());
    const e2 = await refund(b.id, whole(b), REASON, [cash(due(b))], deps());
    expect(e1?.payload).toMatchObject({ slipNo: 1, slipDocumentNo: '0000000001' });
    expect(e2?.payload).toMatchObject({ slipNo: 2, slipDocumentNo: '0000000002' });
    const s = journal.getState();
    expect(s.nextSerial.invoice).toBe(3);
    expect(s.nextSerial.void).toBe(1);
    expect(s.nextSerial.refund).toBe(3);
  });

  it("offline refund of another till's invoice shows the offline message", async () => {
    const err = await refusedWith(
      refund(
        'other-till-invoice' as InvoiceId,
        [{ lineId: 'x', qty: 1 }],
        REASON,
        [cash(100)],
        deps({ online: false }),
      ),
    );
    expect(err.code).toBe('OFFLINE_OTHER_TILL');
    expect(err.message).toBe("Only this till's invoices are available offline");
    expect(supervisorCalls).toHaveLength(0);
  });

  it("online refund of another till's invoice is journaled here and prints with the looked-up invoice", async () => {
    const inv = await sell();
    // Pretend it is another till's: not in this journal, looked up from the hub.
    const foreign: Invoice = {
      ...inv,
      id: 'invoice-till-2-1' as InvoiceId,
      documentNo: '0000000077',
    };
    const online = deps({
      online: true,
      lookupInvoice: () => Promise.resolve({ invoice: foreign, adjustments: [] }),
    });
    const ev = await refund(foreign.id, whole(foreign), REASON, [cash(due(foreign))], online);
    expect(ev?.payload).toMatchObject({
      originalInvoiceId: foreign.id,
      originalDocumentNo: '0000000077',
      slipNo: 1,
    });
    expect(prints[0]?.[1]?.originalInvoice?.id).toBe(foreign.id);
    // This till's own earlier refund counts even though the hub adjustments are empty.
    const err = await refusedWith(
      refund(foreign.id, whole(foreign), REASON, [cash(due(foreign))], online),
    );
    expect(err.code).toBe('REFUND_EXCEEDS_SOLD');
  });

  it('a cancelled supervisor prompt writes nothing', async () => {
    const inv = await sell();
    const before = (await rows()).length;
    const res = await refund(
      inv.id,
      whole(inv),
      REASON,
      [cash(due(inv))],
      deps({ requireSupervisor: () => Promise.resolve(null) }),
    );
    expect(res).toBeNull();
    expect((await rows()).length).toBe(before);
    expect(prints).toHaveLength(0);
  });

  it('validates reason, selection, payment total and reference before asking for a supervisor', async () => {
    const inv = await sell();
    const t = due(inv);
    expect((await refusedWith(refund(inv.id, whole(inv), '', [cash(t)], deps()))).code).toBe(
      'REASON_REQUIRED',
    );
    expect(
      (await refusedWith(refund(inv.id, whole(inv), 'void-customer-changed', [cash(t)], deps())))
        .code,
    ).toBe('REASON_REQUIRED');
    expect((await refusedWith(refund(inv.id, [], REASON, [cash(t)], deps()))).code).toBe(
      'NOTHING_SELECTED',
    );
    expect((await refusedWith(refund(inv.id, whole(inv), REASON, [cash(1)], deps()))).code).toBe(
      'PAYMENT_MISMATCH',
    );
    const card: Payment = { tenderTypeId: 'tender-card', kind: 'card', amount: centavos(t) };
    expect((await refusedWith(refund(inv.id, whole(inv), REASON, [card], deps()))).code).toBe(
      'REFERENCE_REQUIRED',
    );
    expect(supervisorCalls).toHaveLength(0);
  });

  it('a card refund does not kick the drawer', async () => {
    const inv = await sell();
    const card: Payment = {
      tenderTypeId: 'tender-card',
      kind: 'card',
      amount: centavos(due(inv)),
      reference: '9911',
    };
    await refund(inv.id, whole(inv), REASON, [card], deps());
    expect(prints[0]?.[1]?.kickDrawer).toBe(false);
  });

  it('training: T- slip series, never kicks the drawer; a live invoice is refused', async () => {
    const live = await sell();
    await journal.appendEvents([
      { type: 'training.started', actorId: ben, payload: () => ({ supervisorId: ben }) },
    ]);
    const liveErr = await refusedWith(
      refund(live.id, whole(live), REASON, [cash(due(live))], deps()),
    );
    expect(liveErr.code).toBe('NOT_IN_TRAINING');
    const tr = await sell();
    const ev = await refund(tr.id, whole(tr), REASON, [cash(due(tr))], deps());
    expect(ev?.type === 'refund.issued' && ev.payload.slipDocumentNo.startsWith('T')).toBe(true);
    expect(prints[0]?.[1]?.kickDrawer).toBe(false);
  });
});
