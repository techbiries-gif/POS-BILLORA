import { describe, it, expect } from 'vitest';
import {
  bp,
  centavos,
  DEFAULT_PH_TAX_SETTINGS,
  applyScPwd,
  serviceChargeFor,
  serviceChargeBase,
  type InvoiceLine,
  type SalesCategory,
  type ScPwdDetails,
  type TaxClass,
  type TaxSettings,
} from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';

const c = centavos;
const S = DEFAULT_PH_TAX_SETTINGS;
const cats = sampleMaster().salesCategories;
const find = (name: string): SalesCategory => {
  const cat = cats.find((x) => x.name === name);
  if (cat === undefined) throw new Error(`fixture category ${name} missing`);
  return cat;
};
const DINE_IN = find('DINE IN');
const TAKE_OUT = find('TAKE OUT');

const line = (gross: number, taxClass: TaxClass, eligible: boolean, i: number): InvoiceLine => ({
  lineId: `L${String(i)}`,
  pluId: `P${String(i)}`,
  pluCode: `C${String(i)}`,
  name: `Item ${String(i)}`,
  qty: 1,
  unitPrice: c(gross),
  gross: c(gross),
  taxClass,
  scPwdEligible: eligible,
});

const sc = (mode: ScPwdDetails['coverage']): ScPwdDetails => ({
  holders: [{ kind: 'SC', idNo: 'ID-1', name: 'Holder 1' }],
  coverage: mode,
});

const charge = (
  lines: InvoiceLine[],
  d: ScPwdDetails | undefined,
  category: SalesCategory,
  settings: TaxSettings = S,
) =>
  serviceChargeFor({
    category,
    regularByClass: applyScPwd(lines, d, settings).totals.regularByClass,
    settings,
  });

describe('serviceChargeFor', () => {
  it('P1,000 vatable DINE IN, no SC/PWD', () => {
    const regular = applyScPwd([line(100000, 'vatable', true, 1)], undefined, S).totals
      .regularByClass;
    expect(serviceChargeBase(regular, S)).toBe(89285);
    expect(serviceChargeFor({ category: DINE_IN, regularByClass: regular, settings: S })).toEqual({
      serviceCharge: 8928,
      serviceChargeVat: 1071,
    });
  });

  it('SC whole bill -> no service charge', () => {
    expect(charge([line(100000, 'vatable', true, 1)], sc({ mode: 'whole-bill' }), DINE_IN)).toEqual(
      { serviceCharge: 0, serviceChargeVat: 0 },
    );
  });

  it('P1,000, 4 diners, 1 SC, DINE IN', () => {
    const lines = [line(100000, 'vatable', true, 1)];
    const regular = applyScPwd(lines, sc({ mode: 'per-head', diners: 4 }), S).totals.regularByClass;
    expect(regular.vatable).toBe(75000);
    expect(serviceChargeBase(regular, S)).toBe(66964);
    expect(charge(lines, sc({ mode: 'per-head', diners: 4 }), DINE_IN)).toEqual({
      serviceCharge: 6696,
      serviceChargeVat: 803,
    });
  });

  it('SC whole bill + P120 beer (ineligible) DINE IN', () => {
    const lines = [line(100000, 'vatable', true, 1), line(12000, 'vatable', false, 2)];
    const regular = applyScPwd(lines, sc({ mode: 'whole-bill' }), S).totals.regularByClass;
    expect(regular.vatable).toBe(12000);
    expect(serviceChargeBase(regular, S)).toBe(10714);
    expect(charge(lines, sc({ mode: 'whole-bill' }), DINE_IN)).toEqual({
      serviceCharge: 1071,
      serviceChargeVat: 128,
    });
  });

  it('TAKE OUT (0%) -> 0', () => {
    expect(charge([line(100000, 'vatable', true, 1)], undefined, TAKE_OUT)).toEqual({
      serviceCharge: 0,
      serviceChargeVat: 0,
    });
  });

  it('mixed-class base: vatable 100000 + exempt 3000 + zero-rated 50000', () => {
    const regular = applyScPwd(
      [
        line(100000, 'vatable', true, 1),
        line(3000, 'vat-exempt', true, 2),
        line(50000, 'zero-rated', true, 3),
      ],
      undefined,
      S,
    ).totals.regularByClass;
    expect(serviceChargeBase(regular, S)).toBe(142285);
    expect(serviceChargeFor({ category: DINE_IN, regularByClass: regular, settings: S })).toEqual({
      serviceCharge: 14228,
      serviceChargeVat: 1707,
    });
  });

  it('vatRateBp 0 -> service charge VAT 0', () => {
    const s: TaxSettings = { ...S, vatRateBp: bp(0) };
    expect(charge([line(100000, 'vatable', true, 1)], undefined, DINE_IN, s)).toEqual({
      serviceCharge: 10000,
      serviceChargeVat: 0,
    });
  });

  it('half-up rounds once: P1,000 DINE IN', () => {
    const s: TaxSettings = { ...S, rounding: 'half-up' };
    expect(charge([line(100000, 'vatable', true, 1)], undefined, DINE_IN, s)).toEqual({
      serviceCharge: 8929,
      serviceChargeVat: 1071,
    });
  });

  it('P1,000 DINE IN 10%: charge 89.28, VAT on it 10.71', () => {
    const r = charge([line(100000, 'vatable', true, 1)], undefined, DINE_IN);
    expect(r.serviceCharge).toBe(8928);
    expect(r.serviceChargeVat).toBe(1071);
  });
});
