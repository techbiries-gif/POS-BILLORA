import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  centavos,
  DEFAULT_PH_TAX_SETTINGS,
  applyScPwd,
  type InvoiceLine,
  type ScPwdDetails,
  type TaxClass,
} from '../../src/index.js';

const c = centavos;

const line = (gross: number, taxClass: TaxClass, i: number): InvoiceLine => ({
  lineId: `L${String(i)}`,
  pluId: `P${String(i)}`,
  pluCode: `C${String(i)}`,
  name: `Item ${String(i)}`,
  qty: 1,
  unitPrice: c(gross),
  gross: c(gross),
  taxClass,
  scPwdEligible: true,
});

const details = (sc: number, pwd: number, diners: number): ScPwdDetails => ({
  holders: [
    ...Array.from({ length: sc }, (_, i) => ({
      kind: 'SC' as const,
      idNo: `S${String(i)}`,
      name: `Sc ${String(i)}`,
    })),
    ...Array.from({ length: pwd }, (_, i) => ({
      kind: 'PWD' as const,
      idNo: `P${String(i)}`,
      name: `Pwd ${String(i)}`,
    })),
  ],
  coverage: { mode: 'per-head', diners },
});

describe('per-head mixed SC + PWD never claims more than the eligible gross', () => {
  it('1 centavo, 2 diners, 1 SC + 1 PWD, half-up', () => {
    const s = { ...DEFAULT_PH_TAX_SETTINGS, rounding: 'half-up' as const };
    const r = applyScPwd([line(1, 'vat-exempt', 1)], details(1, 1, 2), s);
    expect(r.scPwd?.share).toBe(1);
    expect(r.totals.regularByClass['vat-exempt']).toBe(0);
  });

  it('property: SC share + PWD share <= eligible gross in every class and mode', () => {
    const classes: TaxClass[] = ['vatable', 'vat-exempt', 'zero-rated'];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            gross: fc.integer({ min: 1, max: 100_000_000 }),
            cls: fc.constantFrom(...classes),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.integer({ min: 1, max: 30 }),
        fc.nat(30),
        fc.nat(30),
        fc.constantFrom('truncate' as const, 'half-up' as const),
        (rows, diners, a, b, rounding) => {
          const sc = Math.min(a, diners);
          const pwd = Math.min(b, diners - sc);
          if (sc + pwd < 1) return;
          const s = { ...DEFAULT_PH_TAX_SETTINGS, rounding };
          const lines = rows.map((x, i) => line(x.gross, x.cls, i));
          const r = applyScPwd(lines, details(sc, pwd, diners), s);
          for (const cls of classes) {
            const eligible = lines
              .filter((l) => l.taxClass === cls)
              .reduce((acc, l) => acc + l.gross, 0);
            expect(r.totals.scPwdShareByClass[cls]).toBeGreaterThanOrEqual(0);
            expect(r.totals.scPwdShareByClass[cls]).toBeLessThanOrEqual(eligible);
            expect(r.totals.regularByClass[cls]).toBeGreaterThanOrEqual(0);
          }
          expect(r.totals.scDiscount).toBeGreaterThanOrEqual(0);
          expect(r.totals.pwdDiscount).toBeGreaterThanOrEqual(0);
        },
      ),
      { numRuns: 2000 },
    );
  });
});
