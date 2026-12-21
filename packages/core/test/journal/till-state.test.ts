import { describe, it, expect } from 'vitest';
import {
  applyEvent,
  buildInvoice,
  centavos,
  CoreError,
  foldTillState,
  GENESIS_HASH,
  initialTillState,
  makeEvent,
  nextSerial,
  sealEvent,
  type EnvelopeArgs,
  type Invoice,
  type JournalEvent,
  type UnsealedEvent,
  type ZReading,
  type XReading,
  type ReadingTotals,
} from '../../src/index.js';
import { fixedClock, sampleMaster, sealAll } from '../../src/testing/index.js';

const c = centavos;
const master = sampleMaster();
const clock = fixedClock('2026-12-05T12:00:00.000+08:00');
let n = 0;
const env = (training = false, businessDate = '2026-12-05'): EnvelopeArgs => ({
  eventId: `ev-${String((n += 1))}`,
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  occurredAt: clock(),
  businessDate,
  actorId: 'user-1001',
  training,
});
const invoice = (serialNo: number, training: boolean): Invoice =>
  buildInvoice({
    cart: {
      cartId: `cart-${String(serialNo)}`,
      salesCategoryId: 'cat-dine-in',
      diners: 1,
      lines: [{ lineId: 'L0', pluId: 'plu-adobo', qty: 2 }],
    },
    master,
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: c(100000) }],
    id: `inv-${training ? 't' : 'l'}${String(serialNo)}`,
    serialNo,
    businessDate: '2026-12-05',
    issuedAt: '2026-12-05T12:00:00.000+08:00',
    cashierId: 'user-1001',
    training,
  });
const sale = (serialNo: number, training = false): UnsealedEvent =>
  makeEvent('sale.completed', { invoice: invoice(serialNo, training) }, env(training));
const voidEv = (inv: Invoice, slipNo: number, training = false): UnsealedEvent =>
  makeEvent(
    'invoice.voided',
    {
      invoiceId: inv.id,
      invoiceDocumentNo: inv.documentNo,
      slipNo,
      slipDocumentNo: `V${String(slipNo)}`,
      reasonId: 'void-customer-changed',
      supervisorId: 'user-2001',
      reversed: inv.totals,
      payments: inv.payments,
    },
    env(training),
  );
const totals = (gross: number): ReadingTotals =>
  ({ grossSales: c(gross) }) as unknown as ReadingTotals; // only grossSales matters to the fold
const zReading = (oldGt: number, gross: number, zCounter: number): ZReading => ({
  tillId: 'till-1',
  from: '2026-12-05T08:00:00.000+08:00',
  to: '2026-12-05T22:00:00.000+08:00',
  businessDate: '2026-12-05',
  totals: totals(gross),
  zCounter,
  gtResetCounter: 0,
  oldGrandTotal: c(oldGt),
  newGrandTotal: c(oldGt + gross),
});
const xReading = (): XReading => ({
  readingNo: 1,
  tillId: 'till-1',
  from: '2026-12-05T08:00:00.000+08:00',
  to: '2026-12-05T10:00:00.000+08:00',
  businessDate: '2026-12-05',
  totals: totals(0),
});
const code = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    return e instanceof CoreError ? e.code : 'other';
  }
  return undefined;
};

describe('till state fold', () => {
  it('empty -> serials 1, GT 0, counters 0', () => {
    const s = foldTillState([]);
    expect(s.nextSerial).toEqual({ invoice: 1, void: 1, refund: 1, training: 1 });
    expect(s.grandTotal).toBe(0);
    expect([s.xCounter, s.zCounter, s.gtResetCounter, s.lastSeq]).toEqual([0, 0, 0, 0]);
    expect(s.lastHash).toBe(GENESIS_HASH);
    expect(s.openBusinessDate).toBeNull();
    expect(s.inTraining).toBe(false);
    expect(nextSerial(s, 'invoice')).toBe(1);
  });

  it('3 live sales -> invoice 4, open business date set', () => {
    const es = sealAll([sale(1), sale(2), sale(3)]);
    const s = foldTillState(es);
    expect(nextSerial(s, 'invoice')).toBe(4);
    expect(s.openBusinessDate).toBe('2026-12-05');
    expect(s.lastSeq).toBe(3);
    expect(s.lastHash).toBe((es[2] as JournalEvent).hash);
    expect(s.invoicesById.get('inv-l2')).toEqual({
      documentNo: '0000000002',
      businessDate: '2026-12-05',
      training: false,
      voided: false,
      refundedQty: {},
    });
  });

  it('reading.z -> GT = old + gross, zCounter +1, open date cleared', () => {
    const es = sealAll([
      sale(1),
      makeEvent('reading.z', { reading: zReading(0, 65999, 1) }, env()),
      sale(2),
      makeEvent('reading.z', { reading: zReading(65999, 65999, 2) }, env()),
    ]);
    const mid = foldTillState(es.slice(0, 2));
    expect(mid.grandTotal).toBe(65999);
    expect(mid.zCounter).toBe(1);
    expect(mid.openBusinessDate).toBeNull();
    expect(mid.lastZBusinessDate).toBe('2026-12-05');
    const s = foldTillState(es);
    expect(s.grandTotal).toBe(131998);
    expect(s.zCounter).toBe(2);
    expect(s.nextSerial.invoice).toBe(3);
  });

  it('till.initialized seeds carried GT (reinstall path)', () => {
    const s = foldTillState(
      sealAll([
        makeEvent(
          'till.initialized',
          {
            gtCarriedForward: c(28729465381),
            zCounterCarriedForward: 7,
            gtResetCounter: 1,
            nextSerials: { invoice: 501, void: 12, refund: 3, training: 9 },
          },
          env(),
        ),
      ]),
    );
    expect(s.grandTotal).toBe(28729465381);
    expect(s.zCounter).toBe(7);
    expect(s.gtResetCounter).toBe(1);
    expect(s.nextSerial).toEqual({ invoice: 501, void: 12, refund: 3, training: 9 });
  });

  it('till.initialized later in the chain -> CHAIN_BROKEN', () => {
    const es = sealAll([
      sale(1),
      makeEvent(
        'till.initialized',
        {
          gtCarriedForward: c(0),
          zCounterCarriedForward: 0,
          gtResetCounter: 0,
          nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
        },
        env(),
      ),
    ]);
    expect(code(() => foldTillState(es))).toBe('CHAIN_BROKEN');
  });

  it('training leaves invoice serial, GT, counters, open date untouched', () => {
    const live = sealAll([sale(1)]);
    const before = foldTillState(live);
    const prev = live[0] as JournalEvent;
    const tr: JournalEvent[] = [];
    for (const e of [
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(true)),
      sale(1, true),
      sale(2, true),
      makeEvent('training.ended', { supervisorId: 'user-2001' }, env(true)),
    ]) {
      tr.push(sealEvent(tr[tr.length - 1] ?? prev, e));
    }
    const s = foldTillState([...live, ...tr]);
    expect(s.nextSerial.invoice).toBe(before.nextSerial.invoice);
    expect(s.nextSerial.training).toBe(3);
    expect(s.grandTotal).toBe(before.grandTotal);
    expect(s.zCounter).toBe(before.zCounter);
    expect(s.xCounter).toBe(before.xCounter);
    expect(s.openBusinessDate).toBe(before.openBusinessDate);
    expect(s.inTraining).toBe(false);
    expect(s.invoicesById.get('inv-t2')?.training).toBe(true);
  });

  it('training only (no live sale) keeps openBusinessDate null', () => {
    const s = foldTillState(
      sealAll([
        makeEvent('training.started', { supervisorId: 'user-2001' }, env(false)),
        sale(1, true),
      ]),
    );
    expect(s.inTraining).toBe(true);
    expect(s.openBusinessDate).toBeNull();
    expect(s.nextSerial.invoice).toBe(1);
  });

  it('live void after a training void takes void serial 1', () => {
    const li = invoice(1, false);
    const ti = invoice(1, true);
    const es = sealAll([
      sale(1),
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(false)),
      sale(1, true),
      voidEv(ti, 2, true),
      makeEvent('training.ended', { supervisorId: 'user-2001' }, env(true)),
    ]);
    const mid = foldTillState(es);
    expect(mid.nextSerial.void).toBe(1);
    expect(mid.nextSerial.training).toBe(3);
    const s = foldTillState([...es, sealEvent(es[es.length - 1] as JournalEvent, voidEv(li, 1))]);
    expect(s.nextSerial.void).toBe(2);
    expect(s.invoicesById.get('inv-l1')?.voided).toBe(true);
    expect(s.invoicesById.get('inv-t1')?.voided).toBe(true);
  });

  it('refund.issued advances refund serial and accumulates refundedQty', () => {
    const inv = invoice(1, false);
    const refund = (slipNo: number, qty: number): UnsealedEvent =>
      makeEvent(
        'refund.issued',
        {
          originalInvoiceId: inv.id,
          originalDocumentNo: inv.documentNo,
          slipNo,
          slipDocumentNo: `R${String(slipNo)}`,
          reasonId: 'void-damaged',
          supervisorId: 'user-2001',
          lines: [{ lineId: 'L0', qty }],
          refunded: inv.totals,
          payments: inv.payments,
        },
        env(),
      );
    const s = foldTillState(sealAll([sale(1), refund(1, 1), refund(2, 1)]));
    expect(s.nextSerial.refund).toBe(3);
    expect(s.invoicesById.get('inv-l1')?.refundedQty).toEqual({ L0: 2 });
    expect(s.invoicesById.get('inv-l1')?.voided).toBe(false);
  });

  it('shifts, x readings and no-op events', () => {
    const s = foldTillState(
      sealAll([
        makeEvent('shift.opened', { shiftId: 'sh-1', openingFloat: c(100000) }, env()),
        makeEvent('reading.x', { reading: xReading() }, env()),
        makeEvent('reading.x', { reading: xReading() }, env()),
        makeEvent('drawer.opened', { reason: 'no-sale' }, env()),
      ]),
    );
    expect(s.openShiftId).toBe('sh-1');
    expect(s.xCounter).toBe(2);
    expect(s.lastSeq).toBe(4);
    const closed = foldTillState(
      sealAll([
        makeEvent('shift.opened', { shiftId: 'sh-1', openingFloat: c(0) }, env()),
        makeEvent(
          'shift.closed',
          { shiftId: 'sh-1', declaredCash: c(0), expectedCash: c(0) },
          env(),
        ),
      ]),
    );
    expect(closed.openShiftId).toBeNull();
  });

  it('reading.z / reading.x while inTraining -> TRAINING_ONLY', () => {
    const [started] = sealAll([
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(false)),
    ]) as [JournalEvent];
    const s = applyEvent(initialTillState(), started);
    expect(s.inTraining).toBe(true);
    const z = sealEvent(started, makeEvent('reading.z', { reading: zReading(0, 1, 1) }, env(true)));
    const x = sealEvent(started, makeEvent('reading.x', { reading: xReading() }, env(true)));
    expect(code(() => applyEvent(s, z))).toBe('TRAINING_ONLY');
    expect(code(() => applyEvent(s, x))).toBe('TRAINING_ONLY');
  });

  it('training flag mismatch with state is rejected', () => {
    const [t] = sealAll([sale(1, true)]) as [JournalEvent];
    expect(code(() => applyEvent(initialTillState(), t))).toBe('NOT_IN_TRAINING');
    const [started] = sealAll([
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(false)),
    ]) as [JournalEvent];
    const s = applyEvent(initialTillState(), started);
    const live = sealEvent(started, sale(1));
    expect(code(() => applyEvent(s, live))).toBe('TRAINING_ONLY');
  });

  it('training.started twice / training.ended when not training', () => {
    const [ended] = sealAll([
      makeEvent('training.ended', { supervisorId: 'user-2001' }, env(true)),
    ]) as [JournalEvent];
    expect(code(() => applyEvent(initialTillState(), ended))).toBe('NOT_IN_TRAINING');
    const es = sealAll([
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(false)),
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(true)),
    ]);
    expect(code(() => foldTillState(es))).toBe('TRAINING_ONLY');
  });

  it('broken chain -> CHAIN_BROKEN', () => {
    const es = sealAll([sale(1), sale(2)]);
    expect(code(() => applyEvent(initialTillState(), es[1] as JournalEvent))).toBe('CHAIN_BROKEN');
    const bad = { ...(es[1] as JournalEvent), prevHash: 'f'.repeat(64) } as JournalEvent;
    const s1 = applyEvent(initialTillState(), es[0] as JournalEvent);
    expect(code(() => applyEvent(s1, bad))).toBe('CHAIN_BROKEN');
  });

  it('applyEvent is pure', () => {
    const es = sealAll([sale(1), voidEv(invoice(1, false), 1)]);
    const s1 = applyEvent(initialTillState(), es[0] as JournalEvent);
    const snap = structuredClone(s1);
    const s2 = applyEvent(s1, es[1] as JournalEvent);
    expect(s1).toEqual(snap);
    expect(s2).not.toBe(s1);
    expect(s1.invoicesById.get('inv-l1')?.voided).toBe(false);
    expect(s2.invoicesById.get('inv-l1')?.voided).toBe(true);
    expect(s1.nextSerial.void).toBe(1);
  });
});

describe('testing helpers', () => {
  it('fixedClock steps one minute, +08:00', () => {
    const k = fixedClock('2026-12-05T23:58:00.000+08:00');
    expect([k(), k(), k()]).toEqual([
      '2026-12-05T23:58:00.000+08:00',
      '2026-12-05T23:59:00.000+08:00',
      '2026-12-06T00:00:00.000+08:00',
    ]);
  });
  it('sealAll builds a valid chain', () => {
    const es = sealAll([sale(1), sale(2)]);
    expect(es.map((e) => e.seq)).toEqual([1, 2]);
    expect((es[1] as JournalEvent).prevHash).toBe((es[0] as JournalEvent).hash);
    expect((es[0] as JournalEvent).prevHash).toBe(GENESIS_HASH);
  });
});
