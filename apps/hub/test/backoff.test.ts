import { describe, it, expect } from 'vitest';
import { nextDelayMs } from '../src/sync/backoff.js';

describe('nextDelayMs', () => {
  describe('with rand=()=>1 (maximum)', () => {
    const maxRand = () => 1;

    it('attempt 0 returns 1000', () => {
      expect(nextDelayMs(0, maxRand)).toBe(1000);
    });

    it('attempt 1 returns 2000', () => {
      expect(nextDelayMs(1, maxRand)).toBe(2000);
    });

    it('attempt 2 returns 4000', () => {
      expect(nextDelayMs(2, maxRand)).toBe(4000);
    });

    it('attempt 3 returns 8000', () => {
      expect(nextDelayMs(3, maxRand)).toBe(8000);
    });

    it('attempt 8 returns 256000', () => {
      expect(nextDelayMs(8, maxRand)).toBe(256000);
    });

    it('attempt 9 returns 300000 (capped)', () => {
      expect(nextDelayMs(9, maxRand)).toBe(300000);
    });

    it('attempt 10 returns 300000 (capped)', () => {
      expect(nextDelayMs(10, maxRand)).toBe(300000);
    });

    it('attempt 1000 returns 300000 (large attempt capped)', () => {
      expect(nextDelayMs(1000, maxRand)).toBe(300000);
    });
  });

  describe('with rand=()=>0 (minimum)', () => {
    const minRand = () => 0;

    it('attempt 0 returns 0', () => {
      expect(nextDelayMs(0, minRand)).toBe(0);
    });

    it('attempt 1 returns 0', () => {
      expect(nextDelayMs(1, minRand)).toBe(0);
    });

    it('attempt 10 returns 0', () => {
      expect(nextDelayMs(10, minRand)).toBe(0);
    });
  });

  describe('with custom base and cap', () => {
    const maxRand = () => 1;

    it('respects custom baseMs', () => {
      expect(nextDelayMs(0, maxRand, 2000)).toBe(2000);
      expect(nextDelayMs(1, maxRand, 2000)).toBe(4000);
    });

    it('respects custom capMs', () => {
      expect(nextDelayMs(5, maxRand, 1000, 50000)).toBe(32000);
      expect(nextDelayMs(6, maxRand, 1000, 50000)).toBe(50000);
    });

    it('respects both custom baseMs and capMs', () => {
      expect(nextDelayMs(2, maxRand, 500, 5000)).toBe(2000);
      expect(nextDelayMs(3, maxRand, 500, 5000)).toBe(4000);
      expect(nextDelayMs(4, maxRand, 500, 5000)).toBe(5000); // capped
    });
  });

  describe('with varying rand values', () => {
    it('rand=0.5 gives half the max', () => {
      const halfRand = () => 0.5;
      expect(nextDelayMs(0, halfRand)).toBe(500);
      expect(nextDelayMs(1, halfRand)).toBe(1000);
      expect(nextDelayMs(2, halfRand)).toBe(2000);
    });

    it('rand=0.25 gives quarter the max', () => {
      const quarterRand = () => 0.25;
      expect(nextDelayMs(3, quarterRand)).toBe(2000); // 0.25 * 8000
    });
  });

  describe('error cases', () => {
    const maxRand = () => 1;

    it('negative attempt throws RangeError', () => {
      expect(() => nextDelayMs(-1, maxRand)).toThrow(RangeError);
      expect(() => nextDelayMs(-10, maxRand)).toThrow(RangeError);
    });

    it('non-integer attempt throws RangeError', () => {
      expect(() => nextDelayMs(1.5, maxRand)).toThrow(RangeError);
      expect(() => nextDelayMs(0.1, maxRand)).toThrow(RangeError);
      expect(() => nextDelayMs(2.9, maxRand)).toThrow(RangeError);
    });

    it('NaN attempt throws RangeError', () => {
      expect(() => nextDelayMs(NaN, maxRand)).toThrow(RangeError);
    });

    it('Infinity attempt throws RangeError', () => {
      expect(() => nextDelayMs(Infinity, maxRand)).toThrow(RangeError);
    });
  });

  describe('no Infinity or NaN in results', () => {
    const maxRand = () => 1;
    const minRand = () => 0;

    it('very large attempts do not produce Infinity', () => {
      const result = nextDelayMs(1000, maxRand);
      expect(Number.isFinite(result)).toBe(true);
      expect(result).toBe(300000);
    });

    it('very large attempts with min rand do not produce NaN', () => {
      const result = nextDelayMs(1000, minRand);
      expect(Number.isFinite(result) || result === 0).toBe(true);
      expect(result).toBe(0);
    });
  });

  describe('default parameters', () => {
    it('uses Math.random by default', () => {
      // Just verify it doesn't throw and returns a reasonable value
      const result = nextDelayMs(2);
      expect(typeof result).toBe('number');
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThanOrEqual(4000);
    });

    it('uses default baseMs=1000', () => {
      const maxRand = () => 1;
      const result = nextDelayMs(0, maxRand);
      expect(result).toBe(1000);
    });

    it('uses default capMs=300000', () => {
      const maxRand = () => 1;
      const result = nextDelayMs(10, maxRand);
      expect(result).toBe(300000);
    });
  });
});
