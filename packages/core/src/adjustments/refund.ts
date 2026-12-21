import { CoreError } from '../errors.js';
import { mulQty, sub } from '../money/centavos.js';
import { totalsForLines } from '../invoice/build.js';
import {
  type Invoice,
  type InvoiceLine,
  type InvoiceTotals,
  type PricingBasis,
  type ScPwdDetails,
} from '../invoice/types.js';

const remainingLines = (invoice: Invoice, refunded: Record<string, number>): InvoiceLine[] =>
  invoice.lines
    .map((l) => {
      const qty = l.qty - (refunded[l.lineId] ?? 0);
      return { ...l, qty, gross: mulQty(l.unitPrice, qty) };
    })
    .filter((l) => l.qty > 0);

export const computeRefund = (
  invoice: Invoice,
  lines: Array<{ lineId: string; qty: number }>,
  alreadyRefunded: Record<string, number>,
): InvoiceTotals => {
  // Only the sale's own snapshot is used: never current master data or settings (they may have
  // changed, or the category been deleted, since the sale).
  const basis = invoice.pricingBasis as PricingBasis | undefined;
  if (basis === undefined) {
    throw new CoreError(
      'INVALID_MASTER_DATA',
      `Invoice ${invoice.documentNo} has no refund snapshot (service charge / tax settings)`,
    );
  }
  const category = { serviceChargeBp: basis.serviceChargeBp };
  const settings = basis.tax;
  const after: Record<string, number> = { ...alreadyRefunded };
  for (const r of lines) {
    const sold = invoice.lines.find((l) => l.lineId === r.lineId);
    if (sold === undefined) {
      throw new CoreError('REFUND_EXCEEDS_SOLD', `Unknown line ${r.lineId}`);
    }
    if (!Number.isSafeInteger(r.qty) || r.qty < 1) {
      throw new CoreError('INVALID_MONEY', `Refund quantity must be an integer of at least 1`);
    }
    after[r.lineId] = (after[r.lineId] ?? 0) + r.qty;
    if (after[r.lineId]! > sold.qty) {
      throw new CoreError('REFUND_EXCEEDS_SOLD', `Refund of ${r.lineId} exceeds quantity sold`);
    }
  }
  // Same holders and coverage; the per-line amounts (share/base/discount) are recomputed.
  const scPwd: ScPwdDetails | undefined =
    invoice.scPwd === undefined
      ? undefined
      : { holders: invoice.scPwd.holders, coverage: invoice.scPwd.coverage };
  const before = totalsForLines(
    remainingLines(invoice, alreadyRefunded),
    scPwd,
    category,
    settings,
  );
  const remaining = totalsForLines(remainingLines(invoice, after), scPwd, category, settings);
  const out = { ...before };
  for (const k of Object.keys(out) as Array<keyof InvoiceTotals>) {
    out[k] = sub(before[k], remaining[k]);
  }
  return out;
};
