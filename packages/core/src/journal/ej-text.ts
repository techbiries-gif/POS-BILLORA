import { formatPesos, type Centavos } from '../money/centavos.js';
import { verifyChain } from './chain.js';
import { type JournalEvent } from './events.js';
import { noSaleSlipText } from '../receipts/no-sale-slip.js';
import { type InvoiceTotals } from '../invoice/types.js';
import { formatManila } from '../time/manila.js';

const pesos = (c: Centavos): string => formatPesos(c);

/** '2026-12-07T04:34:56.000Z' -> '2026-12-07 12:34:56' (Manila time, whatever offset the input carries). */
const stamp = (iso: string): string => formatManila(iso, 'second');

const totalsLines = (t: InvoiceTotals): string[] => {
  const items: Array<[string, Centavos]> = [
    ['VATABLE', t.vatableSales],
    ['VAT', t.vatAmount],
    ['EXEMPT', t.vatExemptSales],
    ['ZERO-RATED', t.zeroRatedSales],
    ['SC DISC', t.scDiscount],
    ['PWD DISC', t.pwdDiscount],
    ['SERVICE CHG', t.serviceCharge],
    ['SERVICE CHG VAT', t.serviceChargeVat],
  ];
  return items.filter(([, v]) => v !== 0).map(([k, v]) => `  ${k} ${pesos(v)}`);
};

const detail = (e: JournalEvent): string[] => {
  switch (e.type) {
    case 'sale.completed': {
      const i = e.payload.invoice;
      return [`SI ${i.documentNo} TOTAL ${pesos(i.totals.totalDue)}`, ...totalsLines(i.totals)];
    }
    case 'invoice.voided': {
      const p = e.payload;
      return [
        `VOID SLIP ${p.slipDocumentNo} REF SI ${p.invoiceDocumentNo} AMOUNT ${pesos(p.reversed.totalDue)}`,
        ...totalsLines(p.reversed),
      ];
    }
    case 'refund.issued': {
      const p = e.payload;
      return [
        `REFUND SLIP ${p.slipDocumentNo} REF SI ${p.originalDocumentNo} AMOUNT ${pesos(p.refunded.totalDue)}`,
        ...totalsLines(p.refunded),
      ];
    }
    case 'reading.x': {
      const r = e.payload.reading;
      return [
        `X READING NO ${String(r.readingNo)} GROSS ${pesos(r.totals.grossSales)} NET ${pesos(r.totals.netSales)}`,
      ];
    }
    case 'reading.z': {
      const r = e.payload.reading;
      return [
        `Z READING COUNTER ${String(r.zCounter)} GROSS ${pesos(r.totals.grossSales)} NET ${pesos(r.totals.netSales)}`,
        `OLD GT ${pesos(r.oldGrandTotal)} NEW GT ${pesos(r.newGrandTotal)}`,
      ];
    }
    case 'document.reprinted':
      return [`REPRINT ${e.payload.documentNo}`];
    case 'drawer.opened':
      return [
        `DRAWER ${e.payload.reason}` +
          (e.payload.noSaleReason === undefined ? '' : ` ${e.payload.noSaleReason.toUpperCase()}`) +
          (e.payload.evidence === 'cashier' ? ' (cashier)' : ''),
        ...(e.payload.reason === 'no-sale' && e.payload.noSaleReason !== undefined
          ? noSaleSlipText(e)
          : []),
      ];
    case 'shift.opened':
      return [`SHIFT ${e.payload.shiftId} FLOAT ${pesos(e.payload.openingFloat)}`];
    case 'shift.closed':
      return [
        `SHIFT ${e.payload.shiftId} DECLARED ${pesos(e.payload.declaredCash)} EXPECTED ${pesos(e.payload.expectedCash)}`,
      ];
    case 'till.retired':
      return [`TILL RETIRED LAST SI ${e.payload.lastInvoiceDocumentNo ?? 'NONE'}`];
    default:
      return [];
  }
};

/** Plain-text electronic journal: one block per event, then the chain verdict. */
export const renderJournalText = (events: readonly JournalEvent[]): string[] => {
  const out: string[] = [];
  for (const e of events) {
    out.push(`#${String(e.seq)} ${stamp(e.occurredAt)} ${e.type}${e.training ? ' TRAINING' : ''}`);
    out.push(...detail(e));
  }
  const v = verifyChain(events);
  out.push(v.ok ? 'CHAIN OK' : `CHAIN BROKEN AT ${String((events[v.index] as JournalEvent).seq)}`);
  return out;
};
