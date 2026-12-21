import { describe, expect, it } from 'vitest';
import { KNOWN_PIN_HASH, sampleMaster } from '@pos-base/core/testing';
import { checkPin } from '../../src/auth/pin';

const ana = (): ReturnType<typeof sampleMaster>['users'][number] => {
  const u = sampleMaster().users[0];
  if (!u) throw new Error('no sample user');
  return u;
};

describe('checkPin', () => {
  it('accepts the known PIN and rejects a wrong one', async () => {
    const user = { ...ana(), pinHash: KNOWN_PIN_HASH };
    expect(await checkPin('2580', user)).toBe('ok');
    expect(await checkPin('0000', user)).toBe('bad-pin');
  }, 20_000);
  it('fails closed on a foreign hash format', async () => {
    const user = {
      ...ana(),
      pinHash: '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
    };
    expect(await checkPin('2580', user)).toBe('bad-pin');
  });
  it('a user without a PIN cannot log in', async () => {
    expect(await checkPin('2580', { ...ana(), pinHash: null })).toBe('no-pin');
  });
});
