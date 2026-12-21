import { type MasterDataSnapshot } from '../catalog/types.js';
import { type PrintBlock, type PrintDoc } from '../escpos/doc.js';
import { type Invoice } from '../invoice/types.js';
import { neg } from '../money/centavos.js';
import {
  REPRINT_BANNER,
  TRAINING_BANNER,
  bannerBlock,
  businessHeader,
  formatIssued,
  formatTin,
  money,
  pct,
  receiptFooter,
  row,
  rule,
  supplierFooter,
  text,
} from './common.js';
import { printedRates } from './pricing-rates.js';

export const salesInvoiceDoc = (
  inv: Invoice,
  master: MasterDataSnapshot,
  opts: { reprint: boolean },
): PrintDoc => {
  const t = inv.totals;
  const { tax, serviceChargeBp: bpv } = printedRates(inv, master);
  const cashier = master.users.find((u) => u.id === inv.cashierId)?.name ?? inv.cashierId;
  const d: PrintDoc = [];

  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push(...businessHeader(master));
  d.push(
    inv.training
      ? bannerBlock(TRAINING_BANNER, 'double-height')
      : text('SALES INVOICE', { align: 'center', bold: true, size: 'double' }),
  );
  d.push(
    text(inv.training ? `Training No. ${inv.documentNo}` : `SI No. ${inv.documentNo}`),
    text(formatIssued(inv.issuedAt)),
    text(`Cashier: ${cashier}`),
    text(`Category: ${inv.salesCategoryName}`),
  );
  if (inv.diners > 0) d.push(text(`Diners: ${String(inv.diners)}`));
  d.push(rule);

  for (const l of inv.lines) d.push(row(`${String(l.qty)} x ${l.name}`, money(l.gross)));
  d.push(rule, row('Gross', money(t.grossSales)));
  if (inv.scPwd !== undefined) {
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
  d.push(row('TOTAL DUE', money(t.totalDue), true));
  for (const p of inv.payments) {
    const name = master.tenderTypes.find((x) => x.id === p.tenderTypeId)?.name ?? p.tenderTypeId;
    d.push(row(p.reference ? `${name} ${p.reference}` : name, money(p.amount)));
  }
  d.push(row('CHANGE', money(inv.change)), rule);
  d.push(
    row('VATable Sales', money(t.vatableSales)),
    row('VAT-Exempt Sales', money(t.vatExemptSales)),
    row('Zero-Rated Sales', money(t.zeroRatedSales)),
    row(`VAT Amount (${pct(tax.vatRateBp)}%)`, money(t.vatAmount)),
  );

  if (inv.scPwd !== undefined) {
    for (const h of inv.scPwd.holders) {
      d.push(
        rule,
        text(h.kind),
        text(`ID No. ${h.idNo}`),
        text(`Name: ${h.name}`),
        text(`TIN: ${h.tin === undefined ? '' : formatTin(h.tin)}`),
        text('Signature: ________________________'),
      );
    }
  }
  const buyer: PrintBlock[] = [
    rule,
    text(`Name: ${inv.buyer?.name ?? ''}`),
    text(`TIN: ${inv.buyer?.tin ?? ''}`),
    text(`Address: ${inv.buyer?.address ?? ''}`),
  ];
  d.push(...buyer, rule, ...supplierFooter(master), ...receiptFooter(master));
  if (inv.training) d.push(bannerBlock(TRAINING_BANNER, 'double-height'));
  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push({ kind: 'feed', lines: 3 }, { kind: 'cut' });
  return d;
};
