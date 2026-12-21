import { ZERO, add, sub, sum, type Centavos } from '../money/centavos.js';
import { applyBp, exclusiveOf, roundCentavos } from '../money/rounding.js';
import { CoreError } from '../errors.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import { type TaxClass } from '../catalog/types.js';
import {
  type InvoiceLine,
  type InvoiceTotals,
  type ScPwdDetails,
  type ScPwdHolder,
} from '../invoice/types.js';
import { grossByClass, splitGrossByClass } from './split.js';

export type ScPwdKind = ScPwdHolder['kind'];

export interface ScPwdResult {
  totals: Omit<InvoiceTotals, 'serviceCharge' | 'serviceChargeVat' | 'totalDue'> & {
    scPwdShareByClass: Record<TaxClass, Centavos>;
    /** Gross per class taxed normally (ineligible lines + per-head remainder); Task 9's SC base. */
    regularByClass: Record<TaxClass, Centavos>;
  };
  scPwd?: { share: Centavos; base: Centavos; discount: Centavos };
}

const CLASSES: readonly TaxClass[] = ['vatable', 'vat-exempt', 'zero-rated'];

const zeroByClass = (): Record<TaxClass, Centavos> => ({
  vatable: ZERO,
  'vat-exempt': ZERO,
  'zero-rated': ZERO,
});

/** grossSales − scPwdVatRemoved − scDiscount − pwdDiscount (before service charge). */
export const dueBeforeServiceCharge = (
  t: Pick<InvoiceTotals, 'grossSales' | 'scPwdVatRemoved' | 'scDiscount' | 'pwdDiscount'>,
): Centavos => sub(sub(sub(t.grossSales, t.scPwdVatRemoved), t.scDiscount), t.pwdDiscount);

const validate = (d: ScPwdDetails): void => {
  for (const h of d.holders) {
    if (h.idNo.trim() === '' || h.name.trim() === '') {
      throw new CoreError('INVALID_SC_PWD', 'SC/PWD holder needs a non-empty ID number and name');
    }
  }
};

/** The one place that decides each holder kind's eligible gross share per tax class. */
const sharesByKind = (
  eligible: readonly InvoiceLine[],
  d: ScPwdDetails,
  s: TaxSettings,
): Record<ScPwdKind, Record<TaxClass, Centavos>> => {
  const out = { SC: zeroByClass(), PWD: zeroByClass() };
  if (d.coverage.mode === 'whole-bill') {
    const [holder, ...extra] = d.holders;
    if (holder === undefined || extra.length > 0) {
      throw new CoreError('INVALID_SC_PWD', 'whole-bill SC/PWD requires exactly one holder');
    }
    out[holder.kind] = grossByClass(eligible);
    return out;
  }
  const { diners } = d.coverage;
  if (!Number.isInteger(diners) || diners < 1) {
    throw new CoreError('INVALID_SC_PWD', 'per-head diners must be an integer of at least 1');
  }
  if (d.holders.length < 1 || d.holders.length > diners) {
    throw new CoreError('INVALID_SC_PWD', 'per-head holders must be between 1 and diners');
  }
  const gross = grossByClass(eligible);
  const count: Record<ScPwdKind, number> = { SC: 0, PWD: 0 };
  for (const h of d.holders) count[h.kind] += 1;
  for (const cls of CLASSES) {
    // SC first; PWD is capped at what is left so half-up rounding can never claim more than exists.
    out.SC[cls] = roundCentavos(gross[cls] * count.SC, diners, s.rounding);
    const pwd = roundCentavos(gross[cls] * count.PWD, diners, s.rounding);
    out.PWD[cls] = pwd < sub(gross[cls], out.SC[cls]) ? pwd : sub(gross[cls], out.SC[cls]);
  }
  return out;
};

export const applyScPwd = (
  lines: readonly InvoiceLine[],
  d: ScPwdDetails | undefined,
  s: TaxSettings,
): ScPwdResult => {
  const grossSales = sum(lines.map((l) => l.gross));
  if (d === undefined) {
    const regularByClass = grossByClass(lines);
    return {
      totals: {
        ...splitGrossByClass(regularByClass, s),
        scPwdVatRemoved: ZERO,
        scDiscount: ZERO,
        pwdDiscount: ZERO,
        scPwdShareByClass: zeroByClass(),
        regularByClass,
      },
    };
  }
  validate(d);
  const eligible = lines.filter((l) => l.scPwdEligible);
  const shares = sharesByKind(eligible, d, s);

  const shareByClass = zeroByClass();
  let base = ZERO;
  let vatRemoved = ZERO;
  const discount: Record<ScPwdKind, Centavos> = { SC: ZERO, PWD: ZERO };
  for (const kind of ['SC', 'PWD'] as const) {
    const bp = kind === 'SC' ? s.scDiscountBp : s.pwdDiscountBp;
    for (const cls of CLASSES) {
      const share = shares[kind][cls];
      const classBase = cls === 'vatable' ? exclusiveOf(share, s.vatRateBp, s.rounding) : share;
      shareByClass[cls] = add(shareByClass[cls], share);
      base = add(base, classBase);
      if (cls === 'vatable') vatRemoved = add(vatRemoved, sub(share, classBase));
      discount[kind] = add(discount[kind], applyBp(classBase, bp, s.rounding));
    }
  }

  const allGross = grossByClass(lines);
  const regularByClass = zeroByClass();
  for (const cls of CLASSES) regularByClass[cls] = sub(allGross[cls], shareByClass[cls]);
  const rest = splitGrossByClass(regularByClass, s);

  return {
    totals: {
      grossSales,
      scPwdVatRemoved: vatRemoved,
      scDiscount: discount.SC,
      pwdDiscount: discount.PWD,
      vatableSales: rest.vatableSales,
      vatAmount: rest.vatAmount,
      vatExemptSales: add(rest.vatExemptSales, base),
      zeroRatedSales: rest.zeroRatedSales,
      scPwdShareByClass: shareByClass,
      regularByClass,
    },
    scPwd: {
      share: sum(CLASSES.map((cls) => shareByClass[cls])),
      base,
      discount: add(discount.SC, discount.PWD),
    },
  };
};
