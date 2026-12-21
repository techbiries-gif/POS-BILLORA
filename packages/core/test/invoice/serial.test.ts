import { describe, it, expect } from 'vitest';
import { formatDocumentNo, formatSerial, CoreError } from '../../src/index.js';

describe('serial format', () => {
  it('zero-pads to width', () => {
    expect(formatSerial(1, 10)).toBe('0000000001');
    expect(formatSerial(12, 6)).toBe('000012');
  });
  it('throws when n is too wide or not a positive safe integer', () => {
    expect(() => formatSerial(1_000_000, 6)).toThrow(CoreError);
    expect(() => formatSerial(0, 6)).toThrow(CoreError);
    expect(() => formatSerial(1.5, 6)).toThrow(CoreError);
  });
  it('formats document numbers per series', () => {
    expect(formatDocumentNo('training', 12, 10)).toBe('T-000012');
    expect(formatDocumentNo('invoice', 123, 10)).toBe('0000000123');
    expect(formatDocumentNo('void', 7, 8)).toBe('00000007');
    expect(formatDocumentNo('refund', 7, 8)).toBe('00000007');
  });
});
