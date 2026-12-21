import { type MasterDataSnapshot } from '../catalog/types.js';
import { type PrintBlock, type PrintDoc } from '../escpos/doc.js';
import { type XReading, type ZReading } from '../readings/types.js';
import {
  REPRINT_BANNER,
  bannerBlock,
  businessHeader,
  formatIssued,
  money,
  row,
  rule,
  text,
} from './common.js';

const orDash = (v: string | undefined): string => (v === undefined || v === '' ? '-' : v);

export const readingReportDoc = (
  r: XReading | ZReading,
  master: MasterDataSnapshot,
  opts: { reprint: boolean },
): PrintDoc => {
  const t = r.totals;
  const isZ = 'zCounter' in r;
  const d: PrintDoc = [];

  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push(...businessHeader(master));
  d.push(text(isZ ? 'Z READING' : 'X READING', { align: 'center', bold: true, size: 'double' }));
  d.push(
    text(`Till ${master.till.name} (MIN ${master.till.min})`),
    text(`Business date ${r.businessDate}`),
    text(`From ${formatIssued(r.from)}`),
    text(`To   ${formatIssued(r.to)}`),
  );
  if (isZ) {
    d.push(text(`Z Counter ${String(r.zCounter)}`));
    d.push(text(`Reset Counter ${String(r.gtResetCounter)}`));
  } else {
    d.push(text(`X Reading No. ${String(r.readingNo)}`));
    if (r.shiftId !== undefined) d.push(text(`Shift ${r.shiftId}`));
  }
  d.push(
    rule,
    row('Gross Sales', money(t.grossSales)),
    row('Less VAT (SC/PWD)', money(t.scPwdVatRemoved)),
    row('SC Discount', money(t.scDiscount)),
    row('PWD Discount', money(t.pwdDiscount)),
    row('Voids', money(t.voidAmount)),
    row('Refunds', money(t.refundAmount)),
    row('Service Charge', money(t.serviceCharge)),
    row('VAT on Service Charge', money(t.serviceChargeVat)),
    row('Net Sales', money(t.netSales), true),
    rule,
    row('VATable Sales', money(t.vatableSales)),
    row('VAT Amount', money(t.vatAmount)),
    row('VAT-Exempt Sales', money(t.vatExemptSales)),
    row('Zero-Rated Sales', money(t.zeroRatedSales)),
    rule,
    text('TENDERS', { bold: true }),
  );
  for (const x of t.byTender) {
    // ReadingTotals.byTender[].name holds the tenderTypeId; names come from master data.
    const name = master.tenderTypes.find((m) => m.id === x.tenderTypeId)?.name ?? x.name;
    d.push(row(`${name} (${String(x.count)})`, money(x.amount)));
  }
  d.push(rule, text('SALES CATEGORIES', { bold: true }));
  for (const x of t.bySalesCategory) d.push(row(`${x.name} (${String(x.count)})`, money(x.amount)));
  const c = t.counts;
  const counts: Array<[string, number]> = [
    ['Invoices', c.invoices],
    ['Voided invoices', c.voidedInvoices],
    ['Line voids', c.lineVoids],
    ['Refunds', c.refunds],
    ['Reprints', c.reprints],
    ['Drawer opens', c.drawerOpens],
    ['Diners', c.diners],
    ['SC transactions', c.scTxns],
    ['PWD transactions', c.pwdTxns],
    ['Training transactions', c.trainingEvents],
  ];
  d.push(rule, text('COUNTS', { bold: true }));
  for (const [label, n] of counts) d.push(row(label, String(n)));
  d.push(
    rule,
    row('Beg. SI No.', orDash(t.firstInvoice)),
    row('End SI No.', orDash(t.lastInvoice)),
    row('Beg. Void Slip No.', orDash(t.firstVoidSlip)),
    row('End Void Slip No.', orDash(t.lastVoidSlip)),
    row('Beg. Refund Slip No.', orDash(t.firstRefundSlip)),
    row('End Refund Slip No.', orDash(t.lastRefundSlip)),
  );
  if (isZ) {
    const gt: PrintBlock[] = [
      rule,
      row('Old Grand Total', money(r.oldGrandTotal), true),
      row('New Grand Total', money(r.newGrandTotal), true),
    ];
    d.push(...gt);
  }
  d.push(rule);
  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push({ kind: 'feed', lines: 3 }, { kind: 'cut' });
  return d;
};
