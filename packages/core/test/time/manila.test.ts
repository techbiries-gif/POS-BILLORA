import { describe, it, expect } from 'vitest';
import { formatManila } from '../../src/time/manila.js';
import { formatIssued } from '../../src/receipts/common.js';
import { CoreError } from '../../src/errors.js';

describe('formatManila (Asia/Manila, fixed UTC+08:00)', () => {
  it('converts a Z-suffixed instant (what production emits) to Manila wall clock', () => {
    expect(formatManila('2026-12-07T04:34:56.000Z', 'minute')).toBe('2026-12-07 12:34');
    expect(formatManila('2026-12-07T04:34:56.000Z', 'second')).toBe('2026-12-07 12:34:56');
  });
  it('crosses the date boundary', () => {
    expect(formatManila('2026-12-07T17:30:00.000Z', 'minute')).toBe('2026-12-08 01:30');
    expect(formatManila('2026-12-31T16:00:00.000Z', 'second')).toBe('2027-01-01 00:00:00');
  });
  it('keeps the wall clock of a +08:00 input', () => {
    expect(formatManila('2026-12-07T12:34:56.000+08:00', 'minute')).toBe('2026-12-07 12:34');
  });
  it('honours any other offset', () => {
    expect(formatManila('2026-12-07T00:30:00-05:00', 'minute')).toBe('2026-12-07 13:30');
  });
  it('rejects an invalid timestamp', () => {
    expect(() => formatManila('not a date', 'minute')).toThrow(CoreError);
  });
});

describe('formatIssued', () => {
  it('prints Manila time for a Z-suffixed instant', () => {
    expect(formatIssued('2026-12-07T04:34:56.000Z')).toBe('2026-12-07 12:34');
    expect(formatIssued('2026-12-07T17:30:00.000Z')).toBe('2026-12-08 01:30');
  });
});
