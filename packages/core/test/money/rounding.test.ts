import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { centavos, roundCentavos, applyBp, exclusiveOf, bp, CoreError } from '../../src/index.js';

const c = centavos;

describe('roundCentavos', () => {
  it('truncates toward zero', () => {
    expect(roundCentavos(-1999, 100, 'truncate')).toBe(-19);
    expect(roundCentavos(1999, 100, 'truncate')).toBe(19);
  });
  it('half-up is half away from zero', () => {
    expect(roundCentavos(-1950, 100, 'half-up')).toBe(-20);
    expect(roundCentavos(1950, 100, 'half-up')).toBe(20);
    expect(roundCentavos(1949, 100, 'half-up')).toBe(19);
    expect(roundCentavos(-1949, 100, 'half-up')).toBe(-19);
  });
  it('rejects bad denominators and non-integer numerators', () => {
    expect(() => roundCentavos(1, 0, 'truncate')).toThrow(CoreError);
    expect(() => roundCentavos(1, -5, 'truncate')).toThrow(CoreError);
    expect(() => roundCentavos(1, 1.5, 'truncate')).toThrow(CoreError);
    expect(() => roundCentavos(1.5, 1, 'truncate')).toThrow(CoreError);
  });
  it('is exact beyond 2^53 numerators', () => {
    // 2^60 / 2^10 = 2^50 exactly
    expect(roundCentavos(2 ** 60, 2 ** 10, 'truncate')).toBe(2 ** 50);
  });
});

describe('tax helpers', () => {
  it('exclusiveOf / applyBp vectors', () => {
    expect(exclusiveOf(c(100000), bp(1200), 'truncate')).toBe(89285);
    expect(exclusiveOf(c(100000), bp(1200), 'half-up')).toBe(89286);
    expect(applyBp(c(89285), bp(2000), 'truncate')).toBe(17857);
    expect(applyBp(c(89286), bp(2000), 'half-up')).toBe(17857);
  });
  it('stays exact when gross * 10000 exceeds 2^53 (gross 10^13)', () => {
    const g = c(10 ** 13);
    // 10^13 * 10000 / 11200 = 8928571428571.428...
    expect(exclusiveOf(g, bp(1200), 'truncate')).toBe(8928571428571);
    expect(exclusiveOf(g, bp(1200), 'half-up')).toBe(8928571428571);
    expect(applyBp(g, bp(1200), 'truncate')).toBe(1.2e12);
  });
  it('property: truncated exclusive satisfies the bound', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 ** 10 }), (g) => {
        const x = exclusiveOf(c(g), bp(1200), 'truncate');
        return (
          BigInt(x) * 11200n <= BigInt(g) * 10000n && BigInt(x + 1) * 11200n > BigInt(g) * 10000n
        );
      }),
    );
  });
});
