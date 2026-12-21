import type { InvoiceTotals, JournalEvent } from '@pos-base/core';

export interface VoidEntry {
  tillId: string;
  seq: number;
  eventId: string;
  type: 'invoice.voided' | 'line.voided' | 'refund.issued';
  businessDate: string;
  occurredAt: string;
  documentNo: string | null;
  slipDocumentNo: string | null;
  reasonId: string;
  supervisorId: string | null;
  actorId: string;
  /** Core-computed reversed/refunded totals, verbatim; null for line voids. */
  totals: InvoiceTotals | null;
}

/** Copies fields out of live void/refund events. No arithmetic. Other event types are skipped. */
export const voidEntries = (events: readonly JournalEvent[]): VoidEntry[] => {
  const out: VoidEntry[] = [];
  for (const e of events) {
    if (e.training) continue;
    const base = {
      tillId: e.tillId,
      seq: e.seq,
      eventId: e.eventId,
      businessDate: e.businessDate,
      occurredAt: e.occurredAt,
      actorId: e.actorId,
    };
    if (e.type === 'invoice.voided') {
      const p = e.payload;
      out.push({
        ...base,
        type: e.type,
        documentNo: p.invoiceDocumentNo,
        slipDocumentNo: p.slipDocumentNo,
        reasonId: p.reasonId,
        supervisorId: p.supervisorId,
        totals: p.reversed,
      });
    } else if (e.type === 'refund.issued') {
      const p = e.payload;
      out.push({
        ...base,
        type: e.type,
        documentNo: p.originalDocumentNo,
        slipDocumentNo: p.slipDocumentNo,
        reasonId: p.reasonId,
        supervisorId: p.supervisorId,
        totals: p.refunded,
      });
    } else if (e.type === 'line.voided') {
      const p = e.payload;
      out.push({
        ...base,
        type: e.type,
        documentNo: null,
        slipDocumentNo: null,
        reasonId: p.reasonId,
        supervisorId: p.supervisorId ?? null,
        totals: null,
      });
    }
  }
  return out;
};
