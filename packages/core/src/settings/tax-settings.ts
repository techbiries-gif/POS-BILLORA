import { type BasisPoints } from '../money/centavos.js';
import { type RoundingMode } from '../money/rounding.js';

/** VAT is always total − VATable (decided round 3); there is no method switch. */
export interface TaxSettings {
  vatRateBp: BasisPoints; // 1200 (0 for a non-VAT business)
  scDiscountBp: BasisPoints; // 2000
  pwdDiscountBp: BasisPoints; // 2000
  rounding: RoundingMode; // 'truncate'
}

export const DEFAULT_PH_TAX_SETTINGS: TaxSettings = Object.freeze({
  vatRateBp: 1200 as BasisPoints,
  scDiscountBp: 2000 as BasisPoints,
  pwdDiscountBp: 2000 as BasisPoints,
  rounding: 'truncate',
});

const BP_FIELDS = ['vatRateBp', 'scDiscountBp', 'pwdDiscountBp'] as const;
const KNOWN_KEYS: readonly string[] = [...BP_FIELDS, 'rounding'];

/** Returns readable problems; an empty array means valid. Rejects any unknown key. */
export const validateTaxSettings = (s: unknown): string[] => {
  if (typeof s !== 'object' || s === null || Array.isArray(s)) {
    return ['tax settings must be an object'];
  }
  const o = s as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(o)) {
    if (!KNOWN_KEYS.includes(key)) errors.push(`unknown tax setting: ${key}`);
  }
  for (const f of BP_FIELDS) {
    const v = o[f];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 10000) {
      errors.push(`${f} must be an integer between 0 and 10000`);
    }
  }
  if (o.rounding !== 'truncate' && o.rounding !== 'half-up') {
    errors.push("rounding must be 'truncate' or 'half-up'");
  }
  return errors;
};
