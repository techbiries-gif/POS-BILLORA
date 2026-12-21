import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { pbkdf2Sync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPin, verifyPin, parsePinHash, PIN_HASH_ITERATIONS } from '../../src/auth/pin.js';

const bytes = (start: number, n = 16): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => start + i);
const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url');

const KNOWN_PIN_HASH =
  'pbkdf2-sha256$210000$AAECAwQFBgcICQoLDA0ODw$Et4Dgi7lh45EE_EDjfV56XXKi-9-BTVUvkhGMlvwPCk';

describe('pin hash', () => {
  it('uses 210000 iterations by default', () => {
    expect(PIN_HASH_ITERATIONS).toBe(210_000);
  });

  it('matches the pinned known-answer vector', async () => {
    expect(await hashPin('2580', bytes(0), 210_000)).toBe(KNOWN_PIN_HASH);
  });

  it('matches node:crypto pbkdf2Sync', async () => {
    const salt = bytes(0);
    const dk = pbkdf2Sync('2580', salt, 210_000, 32, 'sha256');
    expect(await hashPin('2580', salt)).toBe(`pbkdf2-sha256$210000$${b64url(salt)}$${b64url(dk)}`);
  });

  it('verifies the right pin and rejects the wrong one', async () => {
    const h = await hashPin('2580', bytes(0));
    expect(await verifyPin('2580', h)).toBe(true);
    expect(await verifyPin('2581', h)).toBe(false);
  });

  it('returns false (never throws) for malformed or null', async () => {
    expect(await verifyPin('2580', 'bcrypt$abc')).toBe(false);
    expect(await verifyPin('2580', null)).toBe(false);
    expect(await verifyPin('2580', '')).toBe(false);
    expect(await verifyPin('2580', 'pbkdf2-sha256$1000$AAAA$BBBB')).toBe(false);
  });

  it('parsePinHash round-trips and rejects weak parameters', async () => {
    const h = await hashPin('2580', bytes(0));
    const p = parsePinHash(h);
    expect(p.iterations).toBe(210_000);
    expect(Array.from(p.salt)).toEqual(Array.from(bytes(0)));
    expect(p.hash.length).toBe(32);
    const weak = `pbkdf2-sha256$1000$${b64url(bytes(0))}$${b64url(bytes(0, 32))}`;
    expect(() => parsePinHash(weak)).toThrowError(
      expect.objectContaining({ code: 'INVALID_PIN_HASH' }),
    );
    const shortSalt = `pbkdf2-sha256$210000$${b64url(bytes(0, 8))}$${b64url(bytes(0, 32))}`;
    expect(() => parsePinHash(shortSalt)).toThrowError(
      expect.objectContaining({ code: 'INVALID_PIN_HASH' }),
    );
    expect(() => parsePinHash('nonsense')).toThrowError(
      expect.objectContaining({ code: 'INVALID_PIN_HASH' }),
    );
  });

  it('hashPin rejects weak inputs', async () => {
    await expect(hashPin('2580', bytes(0), 1000)).rejects.toMatchObject({
      code: 'INVALID_PIN_HASH',
    });
    await expect(hashPin('2580', bytes(0, 8))).rejects.toMatchObject({ code: 'INVALID_PIN_HASH' });
    await expect(hashPin('', bytes(0))).rejects.toMatchObject({ code: 'INVALID_PIN_HASH' });
  });

  it('has zero import statements', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../../src/auth/pin.ts', import.meta.url)),
      'utf8',
    );
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src).not.toMatch(/require\(/);
  });
});

describe('fixture PIN hashes', () => {
  it('verify against the fixture users and KNOWN_PIN_HASH', async () => {
    const { sampleMaster, KNOWN_PIN_HASH } = await import('../../src/testing/index.js');
    const users = sampleMaster().users;
    const pins: Record<string, string> = { '1001': '2580', '2001': '1470', '3001': '3690' };
    for (const u of users) {
      expect(await verifyPin(pins[u.employeeNo] ?? '', u.pinHash)).toBe(true);
      expect(await verifyPin('0000', u.pinHash)).toBe(false);
    }
    expect(await verifyPin('2580', KNOWN_PIN_HASH)).toBe(true);
  });
});
