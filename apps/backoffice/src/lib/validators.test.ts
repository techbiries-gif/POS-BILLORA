import { describe, expect, it } from 'vitest';
import { bpToPercent, branchCodeSchema, percentToBp, tinSchema } from './validators';

describe('tinSchema', () => {
  it('accepts dashed and plain 9-digit TINs and returns digits', () => {
    expect(tinSchema.parse('123-456-789')).toBe('123456789');
    expect(tinSchema.parse('123456789')).toBe('123456789');
  });
  it('rejects too-short and non-numeric TINs', () => {
    expect(tinSchema.safeParse('12345678').success).toBe(false);
    expect(tinSchema.safeParse('12345678a').success).toBe(false);
    expect(tinSchema.safeParse('1234567890').success).toBe(false);
  });
});

describe('branchCodeSchema', () => {
  it('accepts 3 to 5 digits', () => {
    expect(branchCodeSchema.parse('000')).toBe('000');
    expect(branchCodeSchema.parse('00012')).toBe('00012');
  });
  it('rejects 2 digits, 6 digits and letters', () => {
    expect(branchCodeSchema.safeParse('00').success).toBe(false);
    expect(branchCodeSchema.safeParse('000000').success).toBe(false);
    expect(branchCodeSchema.safeParse('00a').success).toBe(false);
  });
});

describe('percent <-> basis points', () => {
  it('converts with integer maths', () => {
    expect(percentToBp('12')).toBe(1200);
    expect(percentToBp('12.5')).toBe(1250);
    expect(percentToBp('0.07')).toBe(7);
    expect(percentToBp('100')).toBe(10000);
    expect(percentToBp('0')).toBe(0);
    expect(percentToBp('1.15')).toBe(115);
  });
  it('rejects bad input', () => {
    expect(percentToBp('')).toBeNull();
    expect(percentToBp('-1')).toBeNull();
    expect(percentToBp('100.01')).toBeNull();
    expect(percentToBp('101')).toBeNull();
    expect(percentToBp('1.234')).toBeNull();
    expect(percentToBp('abc')).toBeNull();
  });
  it('formats bp back to a percent string', () => {
    expect(bpToPercent(1200)).toBe('12');
    expect(bpToPercent(1250)).toBe('12.5');
    expect(bpToPercent(7)).toBe('0.07');
    expect(bpToPercent(2000)).toBe('20');
  });
});
