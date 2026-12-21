import { describe, it, expect } from 'vitest';
import { businessDateFor, assertCanSell } from '../../src/time/business-day.js';
import { CoreError } from '../../src/errors.js';

describe('businessDateFor', () => {
  it('before cut-off belongs to the previous date', () => {
    expect(businessDateFor('2026-12-06T01:30:00+08:00', '05:00')).toBe('2026-12-05');
  });
  it('converts UTC to +08:00', () => {
    expect(businessDateFor('2026-12-05T21:30:00Z', '05:00')).toBe('2026-12-06');
  });
  it('rolls over month and year', () => {
    expect(businessDateFor('2027-01-01T04:59:59+08:00', '05:00')).toBe('2026-12-31');
  });
  it('leap day', () => {
    expect(businessDateFor('2028-03-01T03:00:00+08:00', '05:00')).toBe('2028-02-29');
  });
  it('exactly at cut-off is the new day', () => {
    expect(businessDateFor('2026-12-06T05:00:00.000+08:00', '05:00')).toBe('2026-12-06');
  });
  it('one ms before cut-off is the previous day', () => {
    expect(businessDateFor('2026-12-06T04:59:59.999+08:00', '05:00')).toBe('2026-12-05');
  });
  it('cut-off 00:00 is calendar midnight', () => {
    expect(businessDateFor('2026-12-06T00:00:00+08:00', '00:00')).toBe('2026-12-06');
    expect(businessDateFor('2026-12-05T23:59:59.999+08:00', '00:00')).toBe('2026-12-05');
  });
  it('handles negative offsets', () => {
    // 2026-12-05T16:00-05:00 = 2026-12-06T05:00+08:00
    expect(businessDateFor('2026-12-05T16:00:00-05:00', '05:00')).toBe('2026-12-06');
    expect(businessDateFor('2026-12-05T15:59:59-05:00', '05:00')).toBe('2026-12-05');
  });
  it('rejects invalid timestamp or cut-off', () => {
    for (const [t, c] of [
      ['nope', '05:00'],
      ['2026-12-06T01:30:00+08:00', '5:00'],
      ['2026-12-06T01:30:00+08:00', '24:00'],
      ['2026-12-06T01:30:00+08:00', '05:60'],
      ['2026-12-06T01:30:00+08:00', ''],
    ] as const) {
      try {
        businessDateFor(t, c);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(CoreError);
        expect((e as CoreError).code).toBe('INVALID_MASTER_DATA');
      }
    }
  });
});

describe('assertCanSell', () => {
  const live = (d: string | null, z: string | null = null) => ({
    inTraining: false,
    openBusinessDate: d,
    lastZBusinessDate: z,
  });
  it('refuses a sale on the business date already Z-read, or earlier', () => {
    for (const d of ['2026-12-05', '2026-12-04']) {
      try {
        assertCanSell(live(null, '2026-12-05'), d);
        expect.unreachable();
      } catch (e) {
        expect((e as CoreError).code).toBe('Z_DONE_FOR_DAY');
      }
    }
  });
  it('allows a later date after the Z, and training on a Z-read date', () => {
    expect(() => assertCanSell(live(null, '2026-12-05'), '2026-12-06')).not.toThrow();
    expect(() =>
      assertCanSell(
        { inTraining: true, openBusinessDate: null, lastZBusinessDate: '2026-12-05' },
        '2026-12-05',
      ),
    ).not.toThrow();
  });
  it('throws Z_REQUIRED when open date is older', () => {
    try {
      assertCanSell(live('2026-12-05'), '2026-12-06');
      expect.unreachable();
    } catch (e) {
      expect((e as CoreError).code).toBe('Z_REQUIRED');
    }
  });
  it('same day ok', () => {
    expect(() => assertCanSell(live('2026-12-05'), '2026-12-05')).not.toThrow();
  });
  it('ok after Z (open null)', () => {
    expect(() => assertCanSell(live(null), '2026-12-06')).not.toThrow();
  });
  it('training never gated', () => {
    expect(() =>
      assertCanSell(
        { inTraining: true, openBusinessDate: '2026-12-05', lastZBusinessDate: null },
        '2026-12-06',
      ),
    ).not.toThrow();
  });
  it('03:00 after midnight still belongs to previous day', () => {
    const d = businessDateFor('2026-12-06T03:00:00+08:00', '05:00');
    expect(() => assertCanSell(live('2026-12-05'), d)).not.toThrow();
  });
  it('05:00 starts new day and requires Z', () => {
    const d = businessDateFor('2026-12-06T05:00:00+08:00', '05:00');
    expect(() => assertCanSell(live('2026-12-05'), d)).toThrowError(CoreError);
  });
});
