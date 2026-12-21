// X reading maths and shift cash. Pure: reads a till's journal, never changes it or TillState.
import { CoreError } from '../errors.js';
import { add, sub, sum, ZERO, type Centavos } from '../money/centavos.js';
import { type BusinessDate, type IsoTimestamp } from '../catalog/types.js';
import { type Invoice, type Payment } from '../invoice/types.js';
import { type JournalEvent } from '../journal/events.js';
import { foldTillState } from '../journal/till-state.js';
import { type ReadingTotals, type XReading, type ZReading } from './types.js';

type Of<T extends JournalEvent['type']> = Extract<JournalEvent, { type: T }>;

/** Training toggles and every event recorded in training mode count only as trainingEvents. */
const isTraining = (e: JournalEvent): boolean =>
  e.training || e.type === 'training.started' || e.type === 'training.ended';

/**
 * Events a reading covers. `events` is one till's journal in seq order (may span days).
 * With `shiftId`: from that shift's `shift.opened` through its `shift.closed` (or the end).
 * Without: everything after the last `reading.z` (or from the start).
 * Position only, never a time cut: the till clock can step back (NTP, a manual change), so an
 * event after the previous Z in the journal may carry an earlier `occurredAt` and must still be
 * counted. Unknown shiftId gives [].
 */
export const windowEvents = (
  events: readonly JournalEvent[],
  args: { shiftId?: string },
): JournalEvent[] => {
  let start = 0;
  let end = events.length;
  if (args.shiftId !== undefined) {
    const shiftId = args.shiftId;
    const open = events.findIndex(
      (e) => e.type === 'shift.opened' && e.payload.shiftId === shiftId,
    );
    if (open < 0) return [];
    start = open;
    const close = events.findIndex(
      (e, i) => i > open && e.type === 'shift.closed' && e.payload.shiftId === shiftId,
    );
    if (close >= 0) end = close + 1;
  } else {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i]?.type === 'reading.z') {
        start = i + 1;
        break;
      }
    }
  }
  return events.slice(start, end);
};

/** Payments net of the invoice's change; change comes off cash-kind payments, last one first. */
const netOfChange = (inv: Invoice): Payment[] => {
  const out = inv.payments.map((p) => ({ ...p }));
  let change: Centavos = inv.change;
  for (let i = out.length - 1; i >= 0 && change > 0; i -= 1) {
    const p = out[i];
    if (p === undefined || p.kind !== 'cash') continue;
    const take = (p.amount < change ? p.amount : change) as Centavos;
    p.amount = sub(p.amount, take);
    change = sub(change, take);
  }
  return out;
};

const liveSales = (evs: readonly JournalEvent[]): Invoice[] =>
  evs.flatMap((e) => (e.type === 'sale.completed' && !isTraining(e) ? [e.payload.invoice] : []));

export const computeXReading = (
  events: readonly JournalEvent[],
  args: { shiftId?: string; readingNo: number; to: IsoTimestamp },
): XReading => {
  const first = events[0];
  if (first === undefined) throw new CoreError('INVALID_MASTER_DATA', 'Empty journal');
  // `to` is printed metadata (the reading's own time); `from` is the first covered event's time.
  const win = windowEvents(events, {
    ...(args.shiftId !== undefined ? { shiftId: args.shiftId } : {}),
  });
  const live = win.filter((e) => !isTraining(e));
  const sales = liveSales(live);
  const voids = live.filter((e): e is Of<'invoice.voided'> => e.type === 'invoice.voided');
  const refunds = live.filter((e): e is Of<'refund.issued'> => e.type === 'refund.issued');
  const field = (f: keyof Invoice['totals']): Centavos => sum(sales.map((i) => i.totals[f]));
  // VAT breakdown lines are net of live voids and refunds so they add up to net sales, as on the
  // printed BIR Z-reports (docs/manual/permits Image (13)/(14)). Same events as voidAmount/refundAmount.
  const vatField = (
    f: 'vatableSales' | 'vatAmount' | 'vatExemptSales' | 'zeroRatedSales',
  ): Centavos =>
    sub(
      sub(field(f), sum(voids.map((v) => v.payload.reversed[f]))),
      sum(refunds.map((r) => r.payload.refunded[f])),
    );

  const tenders = new Map<string, { count: number; amount: Centavos }>();
  const cats = new Map<string, { name: string; count: number; amount: Centavos }>();
  for (const inv of sales) {
    for (const p of netOfChange(inv)) {
      const t = tenders.get(p.tenderTypeId) ?? { count: 0, amount: ZERO };
      tenders.set(p.tenderTypeId, { count: t.count + 1, amount: add(t.amount, p.amount) });
    }
    const k = cats.get(inv.salesCategoryId) ?? {
      name: inv.salesCategoryName,
      count: 0,
      amount: ZERO,
    };
    cats.set(inv.salesCategoryId, {
      ...k,
      count: k.count + 1,
      amount: add(k.amount, inv.totals.totalDue),
    });
  }
  const sortedEntries = <V>(m: Map<string, V>): Array<[string, V]> =>
    [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const voidAmount = sum(voids.map((v) => v.payload.reversed.totalDue));
  const refundAmount = sum(refunds.map((r) => r.payload.refunded.totalDue));
  const grossSales = field('grossSales');
  const scPwdVatRemoved = field('scPwdVatRemoved');
  const scDiscount = field('scDiscount');
  const pwdDiscount = field('pwdDiscount');
  const serviceCharge = field('serviceCharge');
  const serviceChargeVat = field('serviceChargeVat');
  // netSales = gross - SC/PWD VAT removed - SC/PWD discounts - voids - refunds + service charge (+ its VAT)
  const netSales = add(
    add(
      sub(
        sub(sub(sub(sub(grossSales, scPwdVatRemoved), scDiscount), pwdDiscount), voidAmount),
        refundAmount,
      ),
      serviceCharge,
    ),
    serviceChargeVat,
  );

  const slips = (
    xs: readonly { payload: { slipDocumentNo: string } }[],
  ): { first?: string; last?: string } => {
    const a = xs[0]?.payload.slipDocumentNo;
    const b = xs[xs.length - 1]?.payload.slipDocumentNo;
    return { ...(a !== undefined ? { first: a } : {}), ...(b !== undefined ? { last: b } : {}) };
  };
  const vs = slips(voids);
  const rs = slips(refunds);
  const firstSale = sales[0];
  const lastSale = sales[sales.length - 1];

  const totals: ReadingTotals = {
    grossSales,
    scPwdVatRemoved,
    scDiscount,
    pwdDiscount,
    voidAmount,
    refundAmount,
    serviceCharge,
    serviceChargeVat,
    netSales,
    vatableSales: vatField('vatableSales'),
    vatAmount: vatField('vatAmount'),
    vatExemptSales: vatField('vatExemptSales'),
    zeroRatedSales: vatField('zeroRatedSales'),
    byTender: sortedEntries(tenders).map(([tenderTypeId, v]) => ({
      tenderTypeId,
      name: tenderTypeId,
      ...v,
    })),
    bySalesCategory: sortedEntries(cats).map(([salesCategoryId, v]) => ({ salesCategoryId, ...v })),
    counts: {
      invoices: sales.length,
      voidedInvoices: voids.length,
      lineVoids: live.filter((e) => e.type === 'line.voided').length,
      refunds: refunds.length,
      reprints: live.filter((e) => e.type === 'document.reprinted').length,
      drawerOpens: live.filter((e) => e.type === 'drawer.opened').length,
      diners: sales.reduce((a, i) => a + i.diners, 0),
      scTxns: sales.filter((i) => i.scPwd?.holders.some((h) => h.kind === 'SC') === true).length,
      pwdTxns: sales.filter((i) => i.scPwd?.holders.some((h) => h.kind === 'PWD') === true).length,
      trainingEvents: win.length - live.length,
    },
    ...(firstSale !== undefined ? { firstInvoice: firstSale.documentNo } : {}),
    ...(lastSale !== undefined ? { lastInvoice: lastSale.documentNo } : {}),
    ...(vs.first !== undefined ? { firstVoidSlip: vs.first } : {}),
    ...(vs.last !== undefined ? { lastVoidSlip: vs.last } : {}),
    ...(rs.first !== undefined ? { firstRefundSlip: rs.first } : {}),
    ...(rs.last !== undefined ? { lastRefundSlip: rs.last } : {}),
  };

  // Business date: first live sale, else last event in the window, else last event overall.
  const businessDate: BusinessDate =
    firstSale?.businessDate ??
    win[win.length - 1]?.businessDate ??
    events[events.length - 1]?.businessDate ??
    first.businessDate;
  return {
    readingNo: args.readingNo,
    tillId: first.tillId,
    ...(args.shiftId !== undefined ? { shiftId: args.shiftId } : {}),
    from: win[0]?.occurredAt ?? args.to,
    to: args.to,
    businessDate,
    totals,
  };
};

/**
 * Expected cash in the drawer for a shift: opening float + cash sales (net of change)
 * - cash handed back on refunds and voids (their `payments` are what went back per tender).
 */
export const computeShiftCash = (
  events: readonly JournalEvent[],
  shiftId: string,
): { openingFloat: Centavos; cashIn: Centavos; cashOut: Centavos; expectedCash: Centavos } => {
  const opened = events.find((e) => e.type === 'shift.opened' && e.payload.shiftId === shiftId);
  if (opened === undefined || opened.type !== 'shift.opened') {
    throw new CoreError('INVALID_MASTER_DATA', `Unknown shift ${shiftId}`);
  }
  const win = windowEvents(events, { shiftId });
  const live = win.filter((e) => !isTraining(e));
  const cashSum = (ps: readonly Payment[]): Centavos =>
    sum(ps.filter((p) => p.kind === 'cash').map((p) => p.amount));
  const cashIn = sum(liveSales(live).map((i) => cashSum(netOfChange(i))));
  const cashOut = sum(
    live.flatMap((e) =>
      e.type === 'invoice.voided' || e.type === 'refund.issued'
        ? [cashSum(e.payload.payments)]
        : [],
    ),
  );
  const openingFloat = opened.payload.openingFloat;
  return { openingFloat, cashIn, cashOut, expectedCash: sub(add(openingFloat, cashIn), cashOut) };
};

/**
 * Z reading: totals as X over every live event since the previous Z, plus the counters and the
 * accumulated grand total (new GT = old GT + gross sales). Apply it by appending a `reading.z` event.
 */
export const computeZReading = (
  events: readonly JournalEvent[],
  args: { businessDate: BusinessDate; to: IsoTimestamp },
): ZReading => {
  const state = foldTillState(events);
  if (state.inTraining) throw new CoreError('TRAINING_ONLY', 'Z reading not allowed in training');
  const x = computeXReading(events, { readingNo: 0, to: args.to });
  return {
    tillId: x.tillId,
    from: x.from,
    to: x.to,
    businessDate: args.businessDate,
    totals: x.totals,
    zCounter: state.zCounter + 1,
    gtResetCounter: state.gtResetCounter,
    oldGrandTotal: state.grandTotal,
    newGrandTotal: add(state.grandTotal, x.totals.grossSales),
  };
};
