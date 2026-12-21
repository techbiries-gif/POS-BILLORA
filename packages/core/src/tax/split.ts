import { ZERO, add, sub, sum, type Centavos } from '../money/centavos.js';
import { exclusiveOf } from '../money/rounding.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import { type TaxClass } from '../catalog/types.js';
import { type InvoiceLine, type InvoiceTotals } from '../invoice/types.js';

export type TaxSplit = Pick<
  InvoiceTotals,
  'grossSales' | 'vatableSales' | 'vatAmount' | 'vatExemptSales' | 'zeroRatedSales'
>;

/** Sums line gross per tax class (absent classes are 0). */
export const grossByClass = (lines: readonly InvoiceLine[]): Record<TaxClass, Centavos> => {
  const acc: Record<TaxClass, Centavos> = { vatable: ZERO, 'vat-exempt': ZERO, 'zero-rated': ZERO };
  for (const l of lines) acc[l.taxClass] = add(acc[l.taxClass], l.gross);
  return acc;
};

/** Splits once per invoice from per-class sums: VAT = ΣvatableGross − exclusiveOf(ΣvatableGross). */
export const splitGrossByClass = (
  byClass: Record<TaxClass, Centavos>,
  s: TaxSettings,
): TaxSplit => {
  const vatableGross = byClass.vatable;
  const vatableSales = exclusiveOf(vatableGross, s.vatRateBp, s.rounding);
  return {
    grossSales: sum([vatableGross, byClass['vat-exempt'], byClass['zero-rated']]),
    vatableSales,
    vatAmount: sub(vatableGross, vatableSales),
    vatExemptSales: byClass['vat-exempt'],
    zeroRatedSales: byClass['zero-rated'],
  };
};

export const splitByTaxClass = (lines: readonly InvoiceLine[], s: TaxSettings): TaxSplit =>
  splitGrossByClass(grossByClass(lines), s);
