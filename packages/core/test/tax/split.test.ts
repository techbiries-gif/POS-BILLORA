import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  centavos,
  bp,
  DEFAULT_PH_TAX_SETTINGS,
  grossByClass,
  splitGrossByClass,
  splitByTaxClass,
  type InvoiceLine,
  type TaxClass,
  type TaxSettings,
} from '../../src/index.js';

const c = centavos;
const S = DEFAULT_PH_TAX_SETTINGS;

const line = (gross: number, taxClass: TaxClass = 'vatable', i = 1): InvoiceLine => ({
  lineId: `L${String(i)}`,
  pluId: `P${String(i)}`,
  pluCode: `C${String(i)}`,
  name: `Item ${String(i)}`,
  qty: 1,
  unitPrice: c(gross),
  gross: c(gross),
  taxClass,
  scPwdEligible: false,
});

describe('grossByClass', () => {
  it('sums gross per tax class, zero for absent classes', () => {
    expect(grossByClass([])).toEqual({ vatable: 0, 'vat-exempt': 0, 'zero-rated': 0 });
    const r = grossByClass([
      line(10000, 'vatable', 1),
      line(2500, 'vatable', 2),
      line(3000, 'vat-exempt', 3),
      line(50000, 'zero-rated', 4),
    ]);
    expect(r).toEqual({ vatable: 12500, 'vat-exempt': 3000, 'zero-rated': 50000 });
  });
});

describe('splitGrossByClass', () => {
  it('splits per-class sums once', () => {
    const r = splitGrossByClass(
      { vatable: c(100000), 'vat-exempt': c(3000), 'zero-rated': c(50000) },
      S,
    );
    expect(r).toEqual({
      grossSales: 153000,
      vatableSales: 89285,
      vatAmount: 10715,
      vatExemptSales: 3000,
      zeroRatedSales: 50000,
    });
  });
});

describe('splitByTaxClass', () => {
  it('one P1,000 vatable line -> 892.85 / 107.15', () => {
    const r = splitByTaxClass([line(100000)], S);
    expect(r.grossSales).toBe(100000);
    expect(r.vatableSales).toBe(89285);
    expect(r.vatAmount).toBe(10715);
    expect(r.vatExemptSales).toBe(0);
    expect(r.zeroRatedSales).toBe(0);
  });

  it('3 x P333.33 lines are split once, not per line', () => {
    const r = splitByTaxClass(
      [line(33333, 'vatable', 1), line(33333, 'vatable', 2), line(33333, 'vatable', 3)],
      S,
    );
    expect(r.grossSales).toBe(99999);
    expect(r.vatableSales).toBe(89284);
    expect(r.vatAmount).toBe(10715);
  });

  it('vat-exempt P30 -> vatExemptSales 3000, VAT 0', () => {
    const r = splitByTaxClass([line(3000, 'vat-exempt')], S);
    expect(r.vatExemptSales).toBe(3000);
    expect(r.vatableSales).toBe(0);
    expect(r.vatAmount).toBe(0);
    expect(r.grossSales).toBe(3000);
  });

  it('zero-rated P500 -> zeroRatedSales 50000', () => {
    const r = splitByTaxClass([line(50000, 'zero-rated')], S);
    expect(r.zeroRatedSales).toBe(50000);
    expect(r.vatableSales).toBe(0);
    expect(r.vatAmount).toBe(0);
  });

  it('mixed cart sums each class', () => {
    const r = splitByTaxClass(
      [
        line(100000, 'vatable', 1),
        line(3000, 'vat-exempt', 2),
        line(50000, 'zero-rated', 3),
        line(20000, 'vat-exempt', 4),
        line(11200, 'vatable', 5),
      ],
      S,
    );
    // vatable gross 111200 -> 111200 * 10000 / 11200 = 99285.71 -> 99285; VAT 11915
    expect(r).toEqual({
      grossSales: 184200,
      vatableSales: 99285,
      vatAmount: 11915,
      vatExemptSales: 23000,
      zeroRatedSales: 50000,
    });
  });

  it('empty cart is all zero', () => {
    expect(splitByTaxClass([], S)).toEqual({
      grossSales: 0,
      vatableSales: 0,
      vatAmount: 0,
      vatExemptSales: 0,
      zeroRatedSales: 0,
    });
  });

  it('0 % VAT: vatable = gross, VAT 0', () => {
    const s: TaxSettings = { ...S, vatRateBp: bp(0) };
    const r = splitByTaxClass([line(100000)], s);
    expect(r.vatableSales).toBe(100000);
    expect(r.vatAmount).toBe(0);
  });

  it('half-up mode: P1,000 -> 89286 / 10714', () => {
    const s: TaxSettings = { ...S, rounding: 'half-up' };
    const r = splitByTaxClass([line(100000)], s);
    expect(r.vatableSales).toBe(89286);
    expect(r.vatAmount).toBe(10714);
  });

  it('vatableSales + vatAmount === sum of vatable gross for random carts', () => {
    const lineArb = fc.record({
      gross: fc.integer({ min: 0, max: 10_000_000 }),
      taxClass: fc.constantFrom<TaxClass>('vatable', 'vat-exempt', 'zero-rated'),
    });
    fc.assert(
      fc.property(
        fc.array(lineArb, { maxLength: 30 }),
        fc.constantFrom<'truncate' | 'half-up'>('truncate', 'half-up'),
        (items, rounding) => {
          const lines = items.map((it, i) => line(it.gross, it.taxClass, i));
          const s: TaxSettings = { ...S, rounding };
          const r = splitByTaxClass(lines, s);
          const vatableGross = lines
            .filter((l) => l.taxClass === 'vatable')
            .reduce((a, l) => a + l.gross, 0);
          expect(r.vatableSales + r.vatAmount).toBe(vatableGross);
          expect(r.grossSales).toBe(lines.reduce((a, l) => a + l.gross, 0));
        },
      ),
    );
  });
});
