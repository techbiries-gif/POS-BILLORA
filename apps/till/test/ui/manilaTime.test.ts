import { describe, it, expect } from 'vitest';
import { clockTime, dateTimeSeconds } from '../../src/ui/manilaTime';

describe('till display times are Manila time whatever the device zone', () => {
  it('clockTime shows HH:MM for a Z-suffixed instant', () => {
    expect(clockTime('2026-12-07T04:34:56.000Z')).toBe('12:34');
    expect(clockTime('2026-12-07T17:30:00.000Z')).toBe('01:30');
  });
  it('dateTimeSeconds shows the Manila date and time with seconds', () => {
    expect(dateTimeSeconds('2026-12-07T17:30:05.000Z')).toBe('2026-12-08 01:30:05');
  });
});
