import { describe, it, expect } from 'vitest';
import { CoreError } from '../src/errors.js';

describe('CoreError', () => {
  it('should create an error with code and message', () => {
    const err = new CoreError('INVALID_MONEY', 'Amount too large');
    expect(err).toBeInstanceOf(CoreError);
    expect(err.code).toBe('INVALID_MONEY');
    expect(err.message).toBe('Amount too large');
    expect(err.name).toBe('CoreError');
  });

  it('should use code as message if none provided', () => {
    const err = new CoreError('NO_PRICE');
    expect(err.code).toBe('NO_PRICE');
    expect(err.message).toBe('NO_PRICE');
  });
});
