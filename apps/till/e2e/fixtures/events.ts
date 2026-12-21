/** Build a valid sealed chain for a till: shift.opened + (count-1) sale.completed. Used by unit and e2e tests. */
import {
  buildInvoice,
  centavos,
  makeEvent,
  type JournalEvent,
  type UnsealedEvent,
} from '@pos-base/core';
import { sampleCarts, sampleMaster, sealAll } from '@pos-base/core/testing';

export function sealedDay(count: number): JournalEvent[] {
  const master = sampleMaster();
  const env = (n: number) => ({
    eventId: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}` as never,
    businessId: master.business.id,
    storeId: master.store.id,
    tillId: master.till.id,
    occurredAt: '2026-12-07T10:00:00.000+08:00' as never,
    businessDate: '2026-12-07' as never,
    actorId: '1001' as never,
    training: false,
  });
  const drafts: UnsealedEvent[] = [
    makeEvent('shift.opened', { shiftId: 'shift-1', openingFloat: centavos(100000) }, env(1)),
  ];
  for (let i = 2; i <= count; i += 1) {
    const invoice = buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(60000) }],
      id: `inv-${String(i)}` as never,
      serialNo: i - 1,
      businessDate: '2026-12-07' as never,
      issuedAt: '2026-12-07T10:00:00.000+08:00' as never,
      cashierId: '1001' as never,
      training: false,
    });
    drafts.push(makeEvent('sale.completed', { invoice }, env(i)));
  }
  return sealAll(drafts);
}
