import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PH_TAX_SETTINGS,
  validateTaxSettings,
  bp,
  type TaxSettings,
} from '../../src/index.js';

const d = DEFAULT_PH_TAX_SETTINGS;

describe('DEFAULT_PH_TAX_SETTINGS', () => {
  it('equals the literal defaults', () => {
    expect(d).toEqual({
      vatRateBp: 1200,
      scDiscountBp: 2000,
      pwdDiscountBp: 2000,
      rounding: 'truncate',
    });
  });
  it('is frozen and valid', () => {
    expect(Object.isFrozen(d)).toBe(true);
    expect(validateTaxSettings(d)).toEqual([]);
  });
});

describe('validateTaxSettings', () => {
  it('accepts vatRateBp 0 (non-VAT business) and half-up', () => {
    const s: TaxSettings = { ...d, vatRateBp: bp(0), rounding: 'half-up' };
    expect(validateTaxSettings(s)).toEqual([]);
  });
  it('accepts the bounds 0 and 10000', () => {
    expect(validateTaxSettings({ ...d, scDiscountBp: 10000, pwdDiscountBp: 0 })).toEqual([]);
  });
  it('rejects a negative vatRateBp', () => {
    expect(validateTaxSettings({ ...d, vatRateBp: -1 }).length).toBeGreaterThan(0);
  });
  it('rejects scDiscountBp over 10000', () => {
    expect(validateTaxSettings({ ...d, scDiscountBp: 10001 }).length).toBeGreaterThan(0);
  });
  it('rejects pwdDiscountBp over 10000 and non-integers', () => {
    expect(validateTaxSettings({ ...d, pwdDiscountBp: 10001 }).length).toBeGreaterThan(0);
    expect(validateTaxSettings({ ...d, vatRateBp: 12.5 }).length).toBeGreaterThan(0);
    expect(validateTaxSettings({ ...d, vatRateBp: '1200' }).length).toBeGreaterThan(0);
  });
  it('rejects unknown rounding', () => {
    expect(validateTaxSettings({ ...d, rounding: 'bankers' }).length).toBeGreaterThan(0);
  });
  it('rejects a vatAmountMethod key by name', () => {
    const errs = validateTaxSettings({ ...d, vatAmountMethod: 'line' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.join(' ')).toContain('vatAmountMethod');
  });
  it('rejects non-objects and missing fields', () => {
    expect(validateTaxSettings(null).length).toBeGreaterThan(0);
    expect(validateTaxSettings([]).length).toBeGreaterThan(0);
    expect(validateTaxSettings('x').length).toBeGreaterThan(0);
    expect(validateTaxSettings({}).length).toBe(4);
  });
});
