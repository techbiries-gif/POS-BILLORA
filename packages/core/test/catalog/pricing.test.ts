import { describe, it, expect } from 'vitest';
import { resolveLinePrice, CoreError, centavos, type CartLine } from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';

const m = sampleMaster();
const plu = (code: string) => {
  const p = m.plus.find((x) => x.code === code);
  if (!p) throw new Error(code);
  return p;
};
const cat = (id: string) => {
  const c = m.salesCategories.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
};
const line = (pluId: string, extra: Partial<CartLine> = {}): CartLine => ({
  lineId: 'l1',
  pluId,
  qty: 1,
  ...extra,
});
const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof CoreError ? e.code : 'other';
  }
  return undefined;
};

describe('resolveLinePrice', () => {
  it('ADOBO is 25000 in DINE IN and 24000 in TAKE OUT', () => {
    const a = plu('ADOBO');
    expect(resolveLinePrice(line(a.id), a, cat('cat-dine-in'))).toEqual({
      unitPrice: 25000,
      taxClass: 'vatable',
    });
    expect(resolveLinePrice(line(a.id), a, cat('cat-take-out')).unitPrice).toBe(24000);
  });
  it('null price at the level -> NO_PRICE', () => {
    const a = { ...plu('ADOBO'), prices: plu('ADOBO').prices.map(() => null) };
    expect(codeOf(() => resolveLinePrice(line(a.id), a, cat('cat-dine-in')))).toBe('NO_PRICE');
  });
  it('OPEN without openPrice -> OPEN_PRICE_REQUIRED; with one uses it', () => {
    const o = plu('OPEN');
    expect(codeOf(() => resolveLinePrice(line(o.id), o, cat('cat-dine-in')))).toBe(
      'OPEN_PRICE_REQUIRED',
    );
    expect(
      resolveLinePrice(line(o.id, { openPrice: centavos(9900) }), o, cat('cat-dine-in')).unitPrice,
    ).toBe(9900);
    expect(
      codeOf(() =>
        resolveLinePrice(line(o.id, { openPrice: centavos(-1) }), o, cat('cat-dine-in')),
      ),
    ).toBe('OPEN_PRICE_REQUIRED');
  });
  it('category taxClassOverride zero-rated applies to every line', () => {
    const c = { ...cat('cat-dine-in'), taxClassOverride: 'zero-rated' as const };
    for (const code of ['ADOBO', 'MINERAL']) {
      const p = plu(code);
      expect(resolveLinePrice(line(p.id), p, c).taxClass).toBe('zero-rated');
    }
  });
  it('keeps the PLU tax class without an override', () => {
    const p = plu('MINERAL');
    expect(resolveLinePrice(line(p.id), p, cat('cat-dine-in')).taxClass).toBe('vat-exempt');
  });
  it('inactive PLU -> UNKNOWN_PLU', () => {
    const p = { ...plu('ADOBO'), active: false };
    expect(codeOf(() => resolveLinePrice(line(p.id), p, cat('cat-dine-in')))).toBe('UNKNOWN_PLU');
  });
});
