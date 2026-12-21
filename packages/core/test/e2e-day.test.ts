import { describe, it, expect } from 'vitest';
import {
  add,
  assertCanSell,
  applyEvent,
  buildInvoice,
  businessDateFor,
  centavos,
  computeRefund,
  computeShiftCash,
  computeXReading,
  computeZReading,
  foldTillState,
  formatDocumentNo,
  initialTillState,
  makeEvent,
  nextSerial,
  printDocFor,
  renderBytes,
  renderJournalText,
  sealEvent,
  verifyChain,
  voidInvoice,
  CoreError,
  type Cart,
  type Invoice,
  type JournalEvent,
  type Payment,
  type ScPwdDetails,
  type TillState,
  type UnsealedEvent,
} from '../src/index.js';
import { fixedClock, sampleCarts, sampleMaster } from '../src/testing/index.js';

const master = sampleMaster();
const GT0 = 29299189660;

const run = (): {
  events: JournalEvent[];
  state: () => TillState;
  invoices: Invoice[];
  training: Invoice[];
  stateBeforeZ: TillState;
  voidInv: Invoice;
} => {
  const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
  const events: JournalEvent[] = [];
  let state = initialTillState();
  let n = 0;
  let training = false;
  const env = (): Parameters<typeof makeEvent>[2] => ({
    eventId: `ev-${String((n += 1))}`,
    businessId: 'biz-1',
    storeId: 'store-1',
    tillId: 'till-1',
    occurredAt: clock(),
    businessDate: '2026-12-05',
    actorId: 'user-1001',
    training,
  });
  const push = (e: UnsealedEvent): JournalEvent => {
    const sealed = sealEvent(events[events.length - 1] ?? null, e);
    events.push(sealed);
    state = applyEvent(state, sealed);
    return sealed;
  };
  const cash = (amount: number): Payment => ({
    tenderTypeId: 'tender-cash',
    kind: 'cash',
    amount: centavos(amount),
  });
  const sell = (cart: Cart, pay: number, scPwd?: ScPwdDetails, isTraining = false): Invoice => {
    const at = clock();
    const bd = businessDateFor(at, '05:00');
    assertCanSell(state, bd);
    const serial = nextSerial(state, isTraining ? 'training' : 'invoice');
    const inv = buildInvoice({
      cart,
      master,
      payments: [cash(pay)],
      id: `inv-${isTraining ? 't' : ''}${String(serial)}`,
      serialNo: serial,
      businessDate: bd,
      issuedAt: at,
      cashierId: 'user-1001',
      training: isTraining,
      ...(scPwd !== undefined ? { scPwd } : {}),
    });
    push(makeEvent('sale.completed', { invoice: inv }, env()));
    return inv;
  };

  push(
    makeEvent(
      'till.initialized',
      {
        gtCarriedForward: centavos(GT0),
        zCounterCarriedForward: 4,
        gtResetCounter: 1,
        nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
      },
      env(),
    ),
  );
  push(makeEvent('shift.opened', { shiftId: 'sh-1', openingFloat: centavos(200000) }, env()));

  const c = sampleCarts();
  const sc: ScPwdDetails = {
    holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Lola Rosa' }],
    coverage: { mode: 'whole-bill' },
  };
  const pwd: ScPwdDetails = {
    holders: [{ kind: 'PWD', idNo: 'PWD-1', name: 'Pedro Cruz' }],
    coverage: { mode: 'per-head', diners: 4 },
  };
  const invoices = [
    sell(c.dineInAdoboRice, 70000),
    sell(c.takeOutAdoboRice, 60000),
    sell(c.noteOpen1000, 80000, sc),
    sell(c.groupOpen1000, 100000, pwd),
    sell(c.beerTakeOut, 24000),
  ];
  const [, refundInv, scInv, , voidInv] = invoices as [Invoice, Invoice, Invoice, Invoice, Invoice];

  // line void on an open cart (not part of any invoice)
  const lineVoided = scInv.lines[0];
  if (lineVoided === undefined) throw new Error('fixture');
  push(
    makeEvent(
      'line.voided',
      { cartId: 'cart-x', line: lineVoided, reasonId: 'void-wrong-item' },
      env(),
    ),
  );

  // training
  const startTraining = (): Parameters<typeof makeEvent>[2] => {
    training = true;
    return env();
  };
  push(makeEvent('training.started', { supervisorId: 'user-2001' }, startTraining()));
  const trainingInv = [
    sell(c.dineInAdoboRice, 70000, undefined, true),
    sell(c.takeOutAdoboRice, 60000, undefined, true),
  ];
  push(makeEvent('training.ended', { supervisorId: 'user-2001' }, env()));
  training = false;

  // invoice void
  const { reversed } = voidInvoice(state, voidInv, 'void-customer-changed', 'user-2001');
  const voidNo = nextSerial(state, 'void');
  push(
    makeEvent(
      'invoice.voided',
      {
        invoiceId: voidInv.id,
        invoiceDocumentNo: voidInv.documentNo,
        slipNo: voidNo,
        slipDocumentNo: formatDocumentNo('void', voidNo, 10),
        reasonId: 'void-customer-changed',
        supervisorId: 'user-2001',
        reversed,
        payments: voidInv.payments,
      },
      env(),
    ),
  );

  // refund 1 RICE from the take-out sale
  const refunded = computeRefund(refundInv, [{ lineId: 'L1', qty: 1 }], {});
  const refundNo = nextSerial(state, 'refund');
  push(
    makeEvent(
      'refund.issued',
      {
        originalInvoiceId: refundInv.id,
        originalDocumentNo: refundInv.documentNo,
        slipNo: refundNo,
        slipDocumentNo: formatDocumentNo('refund', refundNo, 10),
        reasonId: 'void-damaged',
        supervisorId: 'user-2001',
        lines: [{ lineId: 'L1', qty: 1 }],
        refunded,
        payments: [cash(refunded.totalDue)],
      },
      env(),
    ),
  );

  // X reading, shift close, Z reading
  const x = computeXReading(events, { readingNo: 1, shiftId: 'sh-1', to: clock() });
  push(makeEvent('reading.x', { reading: x }, env()));
  const shiftCash = computeShiftCash(events, 'sh-1');
  push(
    makeEvent(
      'shift.closed',
      {
        shiftId: 'sh-1',
        declaredCash: shiftCash.expectedCash,
        expectedCash: shiftCash.expectedCash,
      },
      env(),
    ),
  );
  const stateBeforeZ = state;
  const z = computeZReading(events, { businessDate: '2026-12-05', to: clock() });
  push(makeEvent('reading.z', { reading: z }, env()));

  return {
    events,
    state: () => state,
    invoices,
    training: trainingInv,
    stateBeforeZ,
    voidInv,
  };
};

describe('end-to-end business day', () => {
  const day = run();
  const z = ((): ReturnType<typeof computeZReading> => {
    const e = day.events[day.events.length - 1];
    if (e?.type !== 'reading.z') throw new Error('fixture');
    return e.payload.reading;
  })();

  it('chain verifies and the fold agrees with the Z reading', () => {
    expect(verifyChain(day.events)).toEqual({ ok: true });
    const folded = foldTillState(day.events);
    const liveGross = day.invoices.reduce((a, i) => add(a, i.totals.grossSales), centavos(0));
    expect(z.oldGrandTotal).toBe(GT0);
    expect(z.newGrandTotal).toBe(GT0 + liveGross);
    expect(folded.grandTotal).toBe(z.newGrandTotal);
    expect(folded.zCounter).toBe(5);
    expect(z.zCounter).toBe(5);
    expect(z.gtResetCounter).toBe(1);
  });

  it('invoice serials are 1..5 with no gap from training; slips start at 1', () => {
    expect(day.invoices.map((i) => i.documentNo)).toEqual([
      '0000000001',
      '0000000002',
      '0000000003',
      '0000000004',
      '0000000005',
    ]);
    expect(day.training.map((i) => i.documentNo)).toEqual(['T-000001', 'T-000002']);
    const slips = day.events.flatMap((e) =>
      e.type === 'invoice.voided' || e.type === 'refund.issued' ? [e.payload.slipDocumentNo] : [],
    );
    expect(slips).toEqual(['0000000001', '0000000001']);
    const st = day.state();
    expect(st.nextSerial).toEqual({ invoice: 6, void: 2, refund: 2, training: 3 });
  });

  it('Z totals reconcile', () => {
    const t = z.totals;
    expect(t.counts.invoices).toBe(5);
    expect(t.counts.trainingEvents).toBe(4);
    expect(t.counts.voidedInvoices).toBe(1);
    expect(t.counts.refunds).toBe(1);
    expect(t.counts.lineVoids).toBe(1);
    expect(t.counts.scTxns).toBe(1);
    expect(t.counts.pwdTxns).toBe(1);
    const net =
      t.grossSales -
      t.scPwdVatRemoved -
      t.scDiscount -
      t.pwdDiscount -
      t.voidAmount -
      t.refundAmount +
      t.serviceCharge +
      t.serviceChargeVat;
    expect(t.netSales).toBe(net);
    expect(t.voidAmount).toBe(day.voidInv.totals.totalDue);
    expect(t.firstInvoice).toBe('0000000001');
    expect(t.lastInvoice).toBe('0000000005');
  });

  it('a sale dated the Z-read business day is refused, so the next day is never locked', () => {
    const st = day.state();
    expect(st.lastZBusinessDate).toBe('2026-12-05');
    expect(st.openBusinessDate).toBeNull();
    try {
      assertCanSell(st, '2026-12-05');
      expect.unreachable();
    } catch (e) {
      expect((e as CoreError).code).toBe('Z_DONE_FOR_DAY');
    }
    // nothing was sold, so no Z is owed and the next business day opens normally
    expect(st.openBusinessDate).toBeNull();
    expect(() => assertCanSell(st, '2026-12-06')).not.toThrow();
  });

  it('selling into the next business day is blocked until the Z', () => {
    const next = '2026-12-06';
    expect(() => assertCanSell(day.stateBeforeZ, next)).toThrowError(CoreError);
    try {
      assertCanSell(day.stateBeforeZ, next);
    } catch (e) {
      expect((e as CoreError).code).toBe('Z_REQUIRED');
    }
    // after the Z: build, seal and apply a sale on the next day
    expect(() => assertCanSell(day.state(), next)).not.toThrow();
    const st = day.state();
    const inv = buildInvoice({
      cart: sampleCarts().beerTakeOut,
      master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(24000) }],
      id: 'inv-next',
      serialNo: nextSerial(st, 'invoice'),
      businessDate: next,
      issuedAt: '2026-12-06T09:00:00.000+08:00',
      cashierId: 'user-1001',
      training: false,
    });
    const sale = sealEvent(
      day.events[day.events.length - 1] ?? null,
      makeEvent(
        'sale.completed',
        { invoice: inv },
        {
          eventId: 'ev-next',
          businessId: 'biz-1',
          storeId: 'store-1',
          tillId: 'till-1',
          occurredAt: '2026-12-06T09:00:00.000+08:00',
          businessDate: next,
          actorId: 'user-1001',
          training: false,
        },
      ),
    );
    const after = applyEvent(st, sale);
    expect(after.openBusinessDate).toBe(next);
    expect(inv.documentNo).toBe('0000000006');
  });

  it('every printable event renders to bytes', () => {
    const byId = new Map(
      day.events.flatMap((e) =>
        e.type === 'sale.completed' ? [[e.payload.invoice.id, e.payload.invoice] as const] : [],
      ),
    );
    const printable = new Set([
      'sale.completed',
      'invoice.voided',
      'refund.issued',
      'reading.x',
      'reading.z',
    ]);
    let count = 0;
    for (const e of day.events) {
      if (!printable.has(e.type)) continue;
      const doc = printDocFor(e, { master, invoiceById: (id) => byId.get(id) }, { reprint: false });
      expect(renderBytes(doc, { width: 48 }).length).toBeGreaterThan(0);
      count += 1;
    }
    expect(count).toBe(11); // 5 live + 2 training sales, void, refund, X, Z
  });

  it('journal text ends CHAIN OK', () => {
    const lines = renderJournalText(day.events);
    expect(lines[lines.length - 1]).toBe('CHAIN OK');
  });
});
