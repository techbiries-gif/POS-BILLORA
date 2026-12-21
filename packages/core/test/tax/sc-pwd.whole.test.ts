import { describe, it, expect } from 'vitest';
import {
  centavos,
  DEFAULT_PH_TAX_SETTINGS,
  applyScPwd,
  dueBeforeServiceCharge,
  CoreError,
  type InvoiceLine,
  type ScPwdDetails,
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

const whole = (kind: 'SC' | 'PWD'): ScPwdDetails => ({
  holders: [{ kind, idNo: 'ID-1', name: 'Juan Dela Cruz' }],
  coverage: { mode: 'whole-bill' },
});

const identity = (r: ReturnType<typeof applyScPwd>): void => {
  const t = r.totals;
  expect(t.vatableSales + t.vatAmount + t.vatExemptSales + t.zeroRatedSales).toBe(
    t.grossSales - t.scPwdVatRemoved,
  );
};

describe('applyScPwd whole bill', () => {
  it('note_example: SC on P1,000 vatable', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], whole('SC'), S);
    expect(r.totals).toMatchObject({
      grossSales: 100000,
      vatExemptSales: 89285,
      scPwdVatRemoved: 10715,
      scDiscount: 17857,
      pwdDiscount: 0,
      vatableSales: 0,
      vatAmount: 0,
      zeroRatedSales: 0,
    });
    expect(r.scPwd).toEqual({ share: 100000, base: 89285, discount: 17857 });
    expect(dueBeforeServiceCharge(r.totals)).toBe(71428);
    identity(r);
  });

  it('PWD uses pwdDiscount', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], whole('PWD'), S);
    expect(r.totals.pwdDiscount).toBe(17857);
    expect(r.totals.scDiscount).toBe(0);
    expect(dueBeforeServiceCharge(r.totals)).toBe(71428);
    identity(r);
  });

  it('vat-exempt item P500: base 50000, discount 10000, due 40000', () => {
    const r = applyScPwd([line(50000, 'vat-exempt', true, 1)], whole('SC'), S);
    expect(r.scPwd).toEqual({ share: 50000, base: 50000, discount: 10000 });
    expect(r.totals.scPwdVatRemoved).toBe(0);
    expect(dueBeforeServiceCharge(r.totals)).toBe(40000);
    identity(r);
  });

  it('P1,000 vatable + P500 vat-exempt: base 139285, discount 27857, due 111428', () => {
    const r = applyScPwd(
      [line(100000, 'vatable', true, 1), line(50000, 'vat-exempt', true, 2)],
      whole('SC'),
      S,
    );
    expect(r.scPwd).toEqual({ share: 150000, base: 139285, discount: 27857 });
    expect(r.totals.vatExemptSales).toBe(139285);
    expect(dueBeforeServiceCharge(r.totals)).toBe(111428);
    expect(r.totals.scPwdShareByClass).toEqual({
      vatable: 100000,
      'vat-exempt': 50000,
      'zero-rated': 0,
    });
    identity(r);
  });

  it('ineligible BEER stays vatable', () => {
    const r = applyScPwd(
      [line(100000, 'vatable', true, 1), line(12000, 'vatable', false, 2)],
      whole('SC'),
      S,
    );
    expect(r.totals).toMatchObject({ vatableSales: 10714, vatAmount: 1286, vatExemptSales: 89285 });
    expect(dueBeforeServiceCharge(r.totals)).toBe(83428);
    identity(r);
  });

  it('zero-rated eligible share: base = share, reported in vatExemptSales', () => {
    const r = applyScPwd([line(10000, 'zero-rated', true, 1)], whole('SC'), S);
    expect(r.totals).toMatchObject({ vatExemptSales: 10000, zeroRatedSales: 0, scDiscount: 2000 });
    expect(dueBeforeServiceCharge(r.totals)).toBe(8000);
    identity(r);
  });

  it('no eligible lines yields share 0, not an error', () => {
    const r = applyScPwd([line(12000, 'vatable', false, 1)], whole('SC'), S);
    expect(r.scPwd).toEqual({ share: 0, base: 0, discount: 0 });
    expect(r.totals).toMatchObject({ vatableSales: 10714, vatAmount: 1286, scDiscount: 0 });
    identity(r);
  });

  it('undefined details returns the plain split', () => {
    const r = applyScPwd([line(100000, 'vatable', true, 1)], undefined, S);
    expect(r.scPwd).toBeUndefined();
    expect(r.totals).toEqual({
      grossSales: 100000,
      scPwdVatRemoved: 0,
      scDiscount: 0,
      pwdDiscount: 0,
      vatableSales: 89285,
      vatAmount: 10715,
      vatExemptSales: 0,
      zeroRatedSales: 0,
      scPwdShareByClass: { vatable: 0, 'vat-exempt': 0, 'zero-rated': 0 },
      regularByClass: { vatable: 100000, 'vat-exempt': 0, 'zero-rated': 0 },
    });
    identity(r);
  });

  const code = (fn: () => unknown): string | undefined => {
    try {
      fn();
    } catch (e) {
      return e instanceof CoreError ? e.code : 'other';
    }
    return undefined;
  };
  const lines = [line(100000, 'vatable', true, 1)];

  it('rejects missing idNo / name, blank values and wrong holder count', () => {
    const h = { kind: 'SC' as const, idNo: 'X', name: 'Y' };
    const wb = { mode: 'whole-bill' as const };
    expect(code(() => applyScPwd(lines, { holders: [{ ...h, idNo: '' }], coverage: wb }, S))).toBe(
      'INVALID_SC_PWD',
    );
    expect(
      code(() => applyScPwd(lines, { holders: [{ ...h, name: '  ' }], coverage: wb }, S)),
    ).toBe('INVALID_SC_PWD');
    expect(code(() => applyScPwd(lines, { holders: [h, h], coverage: wb }, S))).toBe(
      'INVALID_SC_PWD',
    );
    expect(code(() => applyScPwd(lines, { holders: [], coverage: wb }, S))).toBe('INVALID_SC_PWD');
  });
});
