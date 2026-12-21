import { type MasterDataSnapshot } from '../catalog/types.js';
import { type PrintDoc } from '../escpos/doc.js';
import { type Invoice } from '../invoice/types.js';
import { type JournalEvent } from '../journal/events.js';
import { mulQty, neg } from '../money/centavos.js';
import {
  REPRINT_BANNER,
  TRAINING_BANNER,
  bannerBlock,
  businessHeader,
  formatIssued,
  money,
  pct,
  receiptFooter,
  row,
  rule,
  supplierFooter,
  text,
} from './common.js';
import { printedRates } from './pricing-rates.js';

export const adjustmentSlipDoc = (
  e: Extract<JournalEvent, { type: 'invoice.voided' | 'refund.issued' }>,
  original: Invoice,
  master: MasterDataSnapshot,
  opts: { reprint: boolean },
): PrintDoc => {
  const isVoid = e.type === 'invoice.voided';
  const p = e.payload;
  const t = 'reversed' in p ? p.reversed : p.refunded;
  const refInvoiceNo = 'invoiceDocumentNo' in p ? p.invoiceDocumentNo : p.originalDocumentNo;
  const { tax, serviceChargeBp: bpv } = printedRates(original, master);
  const reason = master.voidReasons.find((r) => r.id === p.reasonId)?.label ?? p.reasonId;
  const supervisor = master.users.find((u) => u.id === p.supervisorId)?.name ?? p.supervisorId;
  const cashier = master.users.find((u) => u.id === e.actorId)?.name ?? e.actorId;
  const d: PrintDoc = [];

  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push(...businessHeader(master));
  d.push(
    e.training
      ? bannerBlock(TRAINING_BANNER, 'double-height')
      : text(isVoid ? 'VOID SLIP' : 'REFUND SLIP', { align: 'center', bold: true, size: 'double' }),
  );
  if (e.training) d.push(text(isVoid ? 'VOID' : 'REFUND', { align: 'center', bold: true }));
  d.push(
    text(
      e.training
        ? `Training No. ${p.slipDocumentNo}`
        : `${isVoid ? 'Void' : 'Refund'} Slip No. ${p.slipDocumentNo}`,
    ),
    text(`Ref SI No. ${refInvoiceNo}`),
    text(formatIssued(e.occurredAt)),
    text(`Reason: ${reason}`),
    text(`Supervisor: ${supervisor}`),
    text(`Cashier: ${cashier}`),
    rule,
  );

  if (isVoid) {
    for (const l of original.lines) d.push(row(`${String(l.qty)} x ${l.name}`, money(l.gross)));
  } else {
    for (const r of e.payload.lines) {
      const l = original.lines.find((x) => x.lineId === r.lineId);
      if (l === undefined) d.push(row(`${String(r.qty)} x ${r.lineId}`, ''));
      else d.push(row(`${String(r.qty)} x ${l.name}`, money(mulQty(l.unitPrice, r.qty))));
    }
  }

  d.push(rule, row('Gross', money(t.grossSales)));
  if (original.scPwd !== undefined) {
    d.push(row('Less VAT (SC/PWD)', money(neg(t.scPwdVatRemoved))));
    if (t.scDiscount > 0) {
      d.push(row(`Less SC Disc ${pct(tax.scDiscountBp)}%`, money(neg(t.scDiscount))));
    }
    if (t.pwdDiscount > 0) {
      d.push(row(`Less PWD Disc ${pct(tax.pwdDiscountBp)}%`, money(neg(t.pwdDiscount))));
    }
  }
  if (t.serviceCharge > 0) {
    d.push(
      row(
        bpv === undefined ? 'Service Charge' : `Service Charge ${pct(bpv)}%`,
        money(t.serviceCharge),
      ),
      row('VAT on Service Charge', money(t.serviceChargeVat)),
    );
  }
  d.push(row(isVoid ? 'TOTAL VOIDED' : 'TOTAL REFUNDED', money(t.totalDue), true));
  for (const pay of p.payments) {
    const name =
      master.tenderTypes.find((x) => x.id === pay.tenderTypeId)?.name ?? pay.tenderTypeId;
    d.push(row(pay.reference ? `${name} ${pay.reference}` : name, money(pay.amount)));
  }
  d.push(
    rule,
    row('VATable Sales', money(t.vatableSales)),
    row('VAT-Exempt Sales', money(t.vatExemptSales)),
    row('Zero-Rated Sales', money(t.zeroRatedSales)),
    row(`VAT Amount (${pct(tax.vatRateBp)}%)`, money(t.vatAmount)),
    rule,
    text('Customer: ________________________'),
    text('Supervisor: ______________________'),
    rule,
    ...supplierFooter(master),
    ...receiptFooter(master),
  );
  if (e.training) d.push(bannerBlock(TRAINING_BANNER, 'double-height'));
  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push({ kind: 'feed', lines: 3 }, { kind: 'cut' });
  return d;
};
