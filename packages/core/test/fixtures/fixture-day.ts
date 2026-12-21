import { centavos } from '../../src/money/centavos.js';
import { buildInvoice } from '../../src/invoice/build.js';
import { makeEvent, type EnvelopeArgs } from '../../src/journal/factories.js';
import { type Invoice, type InvoiceTotals, type Payment } from '../../src/invoice/types.js';
import { type JournalEvent, type UnsealedEvent } from '../../src/journal/events.js';
import { fixedClock, sampleMaster, sealAll } from '../../src/testing/index.js';

/**
 * The Task 15 fixture day (till-1, 2026-12-05): 3 live sales, a void, a refund, a reprint, a
 * no-sale drawer open and a training session with 2 sales. Shared by the reading and journal tests.
 */
export const fixtureDay = (): {
  events: JournalEvent[];
  invoices: Record<string, Invoice>;
  env: (training?: boolean) => EnvelopeArgs;
  cash: (amount: number) => Payment;
} => {
  const master = sampleMaster();
  const c = centavos;
  const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
  let n = 0;
  const env = (training = false): EnvelopeArgs => ({
    eventId: `ev-${String((n += 1))}`,
    businessId: 'biz-1',
    storeId: 'store-1',
    tillId: 'till-1',
    occurredAt: clock(),
    businessDate: '2026-12-05',
    actorId: 'user-1001',
    training,
  });
  const cash = (amount: number): Payment => ({
    tenderTypeId: 'tender-cash',
    kind: 'cash',
    amount: c(amount),
  });
  const sale = (
    id: string,
    serialNo: number,
    cart: Parameters<typeof buildInvoice>[0]['cart'],
    payments: Payment[],
    extra: { scPwd?: Parameters<typeof buildInvoice>[0]['scPwd']; training?: boolean } = {},
  ): Invoice =>
    buildInvoice({
      cart,
      master,
      payments,
      id,
      serialNo,
      businessDate: '2026-12-05',
      issuedAt: '2026-12-05T12:00:00.000+08:00',
      cashierId: 'user-1001',
      training: extra.training ?? false,
      ...(extra.scPwd !== undefined ? { scPwd: extra.scPwd } : {}),
    });

  // Sale 1: DINE IN ADOBO x2 + RICE x2 = 60000 gross; svc 10% of 53571 = 5357, svc VAT 642 (round 5,
  // service charge is VATable); total 65999; cash 70000, change 4001.
  const inv1 = sale(
    'inv-1',
    1,
    {
      cartId: 'c1',
      salesCategoryId: 'cat-dine-in',
      diners: 2,
      lines: [
        { lineId: 'L0', pluId: 'plu-adobo', qty: 2 },
        { lineId: 'L1', pluId: 'plu-rice', qty: 2 },
      ],
    },
    [cash(70000)],
  );
  // Sale 2: TAKE OUT OPEN 1000.00 whole-bill senior: VAT removed 10715, discount 17857, due 71428.
  const inv2 = sale(
    'inv-2',
    2,
    {
      cartId: 'c2',
      salesCategoryId: 'cat-take-out',
      diners: 1,
      lines: [{ lineId: 'L0', pluId: 'plu-open', qty: 1, openPrice: c(100000) }],
    },
    [cash(71428)],
    {
      scPwd: {
        holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Lola Rosa' }],
        coverage: { mode: 'whole-bill' },
      },
    },
  );
  // Sale 3: TAKE OUT ADOBO (24000) + MINERAL (3000, vat-exempt) = 27000, GCash.
  const gcash: Payment = {
    tenderTypeId: 'tender-gcash',
    kind: 'ewallet',
    amount: c(27000),
    reference: 'GC-1',
  };
  const inv3 = sale(
    'inv-3',
    3,
    {
      cartId: 'c3',
      salesCategoryId: 'cat-take-out',
      diners: 1,
      lines: [
        { lineId: 'L0', pluId: 'plu-adobo', qty: 1 },
        { lineId: 'L1', pluId: 'plu-mineral', qty: 1 },
      ],
    },
    [gcash],
  );
  const tr = (serialNo: number): Invoice =>
    sale(
      `inv-t${String(serialNo)}`,
      serialNo,
      {
        cartId: `ct${String(serialNo)}`,
        salesCategoryId: 'cat-dine-in',
        diners: 5,
        lines: [{ lineId: 'L0', pluId: 'plu-adobo', qty: 4 }],
      },
      [cash(200000)],
      { training: true },
    );

  // Refund of 1 RICE from sale 1, hand-computed. Remaining ADOBOx2 + RICE = 55000 gross:
  // vatable 49107, VAT 5893, svc 4910, svc VAT 589, total 60499. Refund = field-wise difference.
  const refunded: InvoiceTotals = {
    grossSales: c(5000), // 60000 - 55000
    scPwdVatRemoved: c(0),
    scDiscount: c(0),
    pwdDiscount: c(0),
    serviceCharge: c(447), // 5357 - 4910
    serviceChargeVat: c(53), // 642 - 589
    vatableSales: c(4464), // 53571 - 49107
    vatAmount: c(536), // 6429 - 5893
    vatExemptSales: c(0),
    zeroRatedSales: c(0),
    totalDue: c(5500), // 65999 - 60499
  };

  const build = (): JournalEvent[] => {
    const evs: UnsealedEvent[] = [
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
      makeEvent('shift.opened', { shiftId: 'sh-1', openingFloat: c(200000) }, env()),
      makeEvent('sale.completed', { invoice: inv1 }, env()),
      makeEvent('sale.completed', { invoice: inv2 }, env()),
      makeEvent('sale.completed', { invoice: inv3 }, env()),
      makeEvent(
        'invoice.voided',
        {
          invoiceId: inv3.id,
          invoiceDocumentNo: inv3.documentNo,
          slipNo: 1,
          slipDocumentNo: '0000000001',
          reasonId: 'void-customer-changed',
          supervisorId: 'user-2001',
          reversed: inv3.totals,
          payments: inv3.payments,
        },
        env(),
      ),
      makeEvent(
        'refund.issued',
        {
          originalInvoiceId: inv1.id,
          originalDocumentNo: inv1.documentNo,
          slipNo: 1,
          slipDocumentNo: '0000000001',
          reasonId: 'void-damaged',
          supervisorId: 'user-2001',
          lines: [{ lineId: 'L1', qty: 1 }],
          refunded,
          payments: [cash(5500)],
        },
        env(),
      ),
      makeEvent('document.reprinted', { sourceEventId: 'ev-x', documentNo: '0000000001' }, env()),
      makeEvent('drawer.opened', { reason: 'no-sale', supervisorId: 'user-2001' }, env()),
      makeEvent('training.started', { supervisorId: 'user-2001' }, env(true)),
      makeEvent('sale.completed', { invoice: tr(1) }, env(true)),
      makeEvent('sale.completed', { invoice: tr(2) }, env(true)),
      makeEvent('training.ended', { supervisorId: 'user-2001' }, env(true)),
    ];
    return sealAll(evs);
  };

  return {
    events: build(),
    invoices: { 'inv-1': inv1, 'inv-2': inv2, 'inv-3': inv3, 'inv-t1': tr(1), 'inv-t2': tr(2) },
    env,
    cash,
  };
};
