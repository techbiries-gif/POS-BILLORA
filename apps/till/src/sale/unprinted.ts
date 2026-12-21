import type { Invoice, JournalEvent } from '../core';

export interface UnprintedSale {
  event: JournalEvent;
  documentNo: string;
  /** True when some earlier attempt ended "uncertain" (a copy may exist) — print a REPRINT, not the original. */
  reprint: boolean;
}

/**
 * Sales (`sale.completed`, training included) that have no `print.result` of `printed` (Review Focus 1).
 * A queued print is still "not printed". Void / refund slips are not listed here (the plan covers sales).
 */
export function findUnprinted(events: readonly JournalEvent[]): UnprintedSale[] {
  const printed = new Set<string>();
  const uncertain = new Set<string>();
  for (const e of events) {
    if (e.type !== 'print.result') continue;
    const p = e.payload as { sourceEventId: string; status: 'printed' | 'failed' | 'uncertain' };
    if (p.status === 'printed') printed.add(p.sourceEventId);
    else if (p.status === 'uncertain') uncertain.add(p.sourceEventId);
  }
  const out: UnprintedSale[] = [];
  for (const e of events) {
    if (e.type !== 'sale.completed' || printed.has(e.eventId)) continue;
    const invoice = (e.payload as { invoice: Invoice }).invoice;
    out.push({ event: e, documentNo: invoice.documentNo, reprint: uncertain.has(e.eventId) });
  }
  return out;
}
