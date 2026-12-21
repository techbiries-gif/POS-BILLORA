import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { normalizePairingCode, pairingCodeHash } from '../../src/auth/pairing.js';

const KNOWN_PAIRING_HASH = 'dfbc12397e946d85a0047dd92ac834243bed04ef451734a6413bbed209110ecb';

describe('pairing code', () => {
  it('normalises Crockford style', () => {
    expect(normalizePairingCode('abcde-fgh1o')).toBe('ABCDEFGH10');
    expect(normalizePairingCode(' ab cd-il ')).toBe('ABCD11');
  });

  it('rejects characters outside the alphabet', () => {
    expect(() => normalizePairingCode('ABCU')).toThrowError(
      expect.objectContaining({ code: 'INVALID_MASTER_DATA' }),
    );
  });

  it('hashes the normalised code (pinned vector, cross-checked)', () => {
    expect(pairingCodeHash('abcde-fgh1o')).toBe(KNOWN_PAIRING_HASH);
    expect(pairingCodeHash('abcde-fgh1o')).toBe(
      createHash('sha256').update('ABCDEFGH10').digest('hex'),
    );
    expect(pairingCodeHash('ABCDEFGH1O')).toBe(pairingCodeHash('abcde fgh10'));
  });
});
