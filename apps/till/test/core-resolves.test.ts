import { describe, it, expect } from 'vitest';
import { formatPesos, centavos } from '@pos-base/core';

describe('Core resolves', () => {
  it('imports and uses core formatPesos and centavos', () => {
    const result = formatPesos(centavos(123450), { peso: true });
    expect(result).toBe('₱1,234.50');
  });
});
