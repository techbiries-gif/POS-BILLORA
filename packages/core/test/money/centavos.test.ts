import { describe, it, expect } from 'vitest';
import {
  centavos,
  bp,
  ZERO,
  add,
  sub,
  sum,
  neg,
  mulQty,
  parsePesos,
  formatPesos,
  CoreError,
} from '../../src/index.js';

const c = centavos;

describe('centavos / bp', () => {
  it('rejects non-integers and unsafe integers', () => {
    expect(() => centavos(1.5)).toThrow(CoreError);
    expect(() => centavos(2 ** 53)).toThrow(CoreError);
    expect(() => centavos(Number.NaN)).toThrow(CoreError);
    try {
      centavos(1.5);
    } catch (e) {
      expect((e as CoreError).code).toBe('INVALID_MONEY');
    }
    expect(centavos(-5)).toBe(-5);
    expect(bp(1200)).toBe(1200);
    expect(() => bp(0.5)).toThrow(CoreError);
  });

  it('arithmetic helpers', () => {
    expect(ZERO).toBe(0);
    expect(add(c(100), c(250))).toBe(350);
    expect(sub(c(100), c(250))).toBe(-150);
    expect(sum([c(1), c(2), c(3)])).toBe(6);
    expect(sum([])).toBe(0);
    expect(neg(c(500))).toBe(-500);
    expect(mulQty(c(1999), 3)).toBe(5997);
    expect(() => mulQty(c(1999), 1.5)).toThrow(CoreError);
    expect(() => add(c(2 ** 53 - 1), c(1))).toThrow(CoreError);
  });
});

describe('parsePesos', () => {
  it('parses valid input', () => {
    expect(parsePesos('1,234.50')).toBe(123450);
    expect(parsePesos('0.5')).toBe(50);
    expect(parsePesos('120.5')).toBe(12050);
    expect(parsePesos('₱99')).toBe(9900);
    expect(parsePesos('  100 ')).toBe(10000);
  });
  it.each(['1.234', '-5', 'abc', '', '₱', '1.', '.5x'])('throws INVALID_MONEY for %j', (s) => {
    expect(() => parsePesos(s)).toThrow(CoreError);
    try {
      parsePesos(s);
    } catch (e) {
      expect((e as CoreError).code).toBe('INVALID_MONEY');
    }
  });
});

describe('formatPesos', () => {
  it('formats', () => {
    expect(formatPesos(c(29319983460))).toBe('293,199,834.60');
    expect(formatPesos(c(-4500))).toBe('-45.00');
    expect(formatPesos(c(125000), { peso: true })).toBe('₱1,250.00');
    expect(formatPesos(c(125000), { thousands: false })).toBe('1250.00');
    expect(formatPesos(c(5))).toBe('0.05');
    expect(formatPesos(c(0))).toBe('0.00');
    expect(formatPesos(c(-4500), { peso: true })).toBe('-₱45.00');
  });
});
