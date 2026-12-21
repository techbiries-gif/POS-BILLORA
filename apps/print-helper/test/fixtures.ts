import { buildInvoice, centavos, makeEvent, printDocFor, renderBytes } from '@pos-base/core';
import { fixedClock, sampleCarts, sampleMaster, sealAll } from '@pos-base/core/testing';

/** Realistic sale receipt bytes (sales invoice + drawer kick) from core's public API. */
export function sampleSaleBytes(): Uint8Array {
  const master = sampleMaster();
  const clock = fixedClock('2026-12-05T09:00:00.000+08:00');
  const invoice = buildInvoice({
    cart: sampleCarts().dineInAdoboRice,
    master,
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(70000) }],
    id: 'inv-1',
    serialNo: 1,
    businessDate: '2026-12-05',
    issuedAt: '2026-12-05T12:00:00.000+08:00',
    cashierId: 'user-1001',
    training: false,
  });
  const [event] = sealAll([
    makeEvent(
      'sale.completed',
      { invoice },
      {
        eventId: 'ev-1',
        businessId: 'biz-1',
        storeId: 'store-1',
        tillId: 'till-1',
        occurredAt: clock(),
        businessDate: '2026-12-05',
        actorId: 'user-1001',
        training: false,
      },
    ),
  ]);
  if (event === undefined) throw new Error('no event');
  const doc = printDocFor(
    event,
    { master, invoiceById: (id) => (id === invoice.id ? invoice : undefined) },
    { reprint: false, kickDrawer: true },
  );
  return renderBytes(doc, { width: 48 });
}
