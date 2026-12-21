import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  centavos,
  DEFAULT_PH_TAX_SETTINGS,
  applyScPwd,
  dueBeforeServiceCharge,
  CoreError,
  type InvoiceLine,
  type ScPwdDetails,
  type ScPwdHolder,
  type TaxClass,
} from '../../src/index.js';

const c = centavos;
const S = DEFAULT_PH_TAX_SETTINGS;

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

const holder = (kind: 'SC' | 'PWD', i = 1): ScPwdHolder => ({
  kind,
  idNo: `ID-${String(i)}`,
  name: `Holder ${String(i)}`,
});

const perHead = (kinds: ('SC' | 'PWD')[], diners: number): ScPwdDetails => ({
  holders: kinds.map((k, i) => holder(k, i + 1)),
  coverage: { mode: 'per-head', diners },
});

const identity = (r: ReturnType<typeof applyScPwd>): void => {
  const t = r.totals;
  expect(t.vatableSales + t.vatAmount + t.vatExemptSales + t.zeroRatedSales).toBe(
    t.grossSales - t.scPwdVatRemoved,
  );
};

describe('applyScPwd per head', () => {
  it('P1,000, 4 diners, 1 SC', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], perHead(['SC'], 4), S);
    expect(r.scPwd).toEqual({ share: 25000, base: 22321, discount: 4464 });
    expect(r.totals).toMatchObject({
      grossSales: 100000,
      scPwdVatRemoved: 2679,
      scDiscount: 4464,
      pwdDiscount: 0,
      vatableSales: 66964,
      vatAmount: 8036,
      vatExemptSales: 22321,
      zeroRatedSales: 0,
    });
    expect(r.totals.scPwdShareByClass.vatable).toBe(25000);
    expect(r.totals.regularByClass).toEqual({ vatable: 75000, 'vat-exempt': 0, 'zero-rated': 0 });
    expect(dueBeforeServiceCharge(r.totals)).toBe(92857);
    identity(r);
  });

  it('P1,000, 3 diners, 1 PWD', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], perHead(['PWD'], 3), S);
    expect(r.scPwd).toEqual({ share: 33333, base: 29761, discount: 5952 });
    expect(r.totals).toMatchObject({
      scPwdVatRemoved: 3572,
      scDiscount: 0,
      pwdDiscount: 5952,
      vatableSales: 59524,
      vatAmount: 7143,
      vatExemptSales: 29761,
    });
    expect(r.totals.regularByClass.vatable).toBe(66667);
    expect(dueBeforeServiceCharge(r.totals)).toBe(90476);
    identity(r);
  });

  it('P2,500, 5 diners, 2 SC', () => {
    const r = applyScPwd([line(250000, 'vatable', true, 1)], perHead(['SC', 'SC'], 5), S);
    expect(r.scPwd).toEqual({ share: 100000, base: 89285, discount: 17857 });
    expect(r.totals).toMatchObject({
      vatableSales: 133928,
      vatAmount: 16072,
      vatExemptSales: 89285,
      scDiscount: 17857,
    });
    expect(r.totals.regularByClass.vatable).toBe(150000);
    expect(dueBeforeServiceCharge(r.totals)).toBe(221428);
    identity(r);
  });

  it('1 SC + 1 PWD keeps the two discounts separate', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], perHead(['SC', 'PWD'], 4), S);
    expect(r.totals).toMatchObject({ scDiscount: 4464, pwdDiscount: 4464 });
    expect(r.totals.regularByClass.vatable).toBe(50000);
    expect(r.scPwd).toEqual({ share: 50000, base: 44642, discount: 8928 });
    identity(r);
  });

  it('4 SC holders of 4 diners equals the whole-bill result', () => {
    const lines = [line(100000, 'vatable', true, 1)];
    const ph = applyScPwd(lines, perHead(['SC', 'SC', 'SC', 'SC'], 4), S);
    const wb = applyScPwd(lines, { holders: [holder('SC')], coverage: { mode: 'whole-bill' } }, S);
    expect(ph).toEqual(wb);
    expect(ph.scPwd).toEqual({ share: 100000, base: 89285, discount: 17857 });
  });

  it('mixed classes: P1,000 vatable + P500 vat-exempt, 4 diners, 1 SC', () => {
    const r = applyScPwd(
      [line(100000, 'vatable', true, 1), line(50000, 'vat-exempt', true, 2)],
      perHead(['SC'], 4),
      S,
    );
    expect(r.totals.scPwdShareByClass).toEqual({
      vatable: 25000,
      'vat-exempt': 12500,
      'zero-rated': 0,
    });
    expect(r.totals.regularByClass).toEqual({
      vatable: 75000,
      'vat-exempt': 37500,
      'zero-rated': 0,
    });
    expect(r.totals).toMatchObject({
      scDiscount: 4464 + 2500,
      scPwdVatRemoved: 2679,
      vatableSales: 66964,
      vatAmount: 8036,
      vatExemptSales: 22321 + 12500 + 37500,
    });
    expect(r.totals.vatExemptSales).toBe(72321);
    expect(r.scPwd).toEqual({ share: 37500, base: 34821, discount: 6964 });
    expect(dueBeforeServiceCharge(r.totals)).toBe(150000 - 2679 - 6964);
    identity(r);
  });

  it('ineligible BEER stays regular in per-head mode', () => {
    const r = applyScPwd(
      [line(100000, 'vatable', true, 1), line(12000, 'vatable', false, 2)],
      perHead(['SC'], 4),
      S,
    );
    // regular vatable = 75000 + 12000 = 87000, split once
    expect(r.totals.regularByClass.vatable).toBe(87000);
    expect(r.totals).toMatchObject({
      grossSales: 112000,
      vatableSales: 77678,
      vatAmount: 9322,
      vatExemptSales: 22321,
      scDiscount: 4464,
      scPwdVatRemoved: 2679,
    });
    expect(dueBeforeServiceCharge(r.totals)).toBe(112000 - 2679 - 4464);
    identity(r);
  });

  it('undefined details gives regularByClass = gross by class', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], undefined, S);
    expect(r.totals.regularByClass).toEqual({ vatable: 100000, 'vat-exempt': 0, 'zero-rated': 0 });
  });

  const code = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (e) {
      return e instanceof CoreError ? e.code : 'other';
    }
    return undefined;
  };

  it('rejects 0 holders, holders > diners and bad diners', () => {
    const lines = [line(100000, 'vatable', true, 1)];
    expect(code(() => applyScPwd(lines, perHead([], 4), S))).toBe('INVALID_SC_PWD');
    expect(code(() => applyScPwd(lines, perHead(['SC', 'SC', 'PWD'], 2), S))).toBe(
      'INVALID_SC_PWD',
    );
    expect(code(() => applyScPwd(lines, perHead(['SC'], 0), S))).toBe('INVALID_SC_PWD');
    expect(code(() => applyScPwd(lines, perHead(['SC'], 2.5), S))).toBe('INVALID_SC_PWD');
  });

  it('property: share <= eligible gross, regular >= 0, identity holds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 1, max: 20 }).chain((diners) =>
          fc.tuple(
            fc.constant(diners),
            fc.array(fc.constantFrom('SC' as const, 'PWD' as const), {
              minLength: 1,
              maxLength: diners,
            }),
          ),
        ),
        (eligibleGross, otherGross, [diners, kinds]) => {
          const r = applyScPwd(
            [line(eligibleGross, 'vatable', true, 1), line(otherGross, 'vatable', false, 2)],
            perHead(kinds, diners),
            S,
          );
          expect(r.scPwd?.share ?? 0).toBeLessThanOrEqual(eligibleGross);
          expect(r.totals.regularByClass.vatable).toBeGreaterThanOrEqual(0);
          identity(r);
        },
      ),
    );
  });
});
