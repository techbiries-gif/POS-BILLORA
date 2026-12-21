import { describe, it, expect } from 'vitest';
import { uuidv7 } from '../src/ids';

describe('uuidv7', () => {
  it('has version 7 and RFC variant', () => {
    const id = uuidv7();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it('orders lexically across milliseconds', () => {
    const real = Date.now;
    try {
      Date.now = () => 1_800_000_000_000;
      const a = uuidv7();
      Date.now = () => 1_800_000_000_001;
      const b = uuidv7();
      expect(a < b).toBe(true);
    } finally {
      Date.now = real;
    }
  });
  it('is unique', () => {
    expect(new Set(Array.from({ length: 200 }, () => uuidv7())).size).toBe(200);
  });
});
