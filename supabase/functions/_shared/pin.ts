// No imports on purpose: the cloud copies this file byte-for-byte into a Deno Edge Function.

export const PIN_HASH_ITERATIONS = 210_000 as const;

const MIN_ITERATIONS = 100_000;
const MIN_SALT_BYTES = 16;
const HASH_BYTES = 32;
const PREFIX = 'pbkdf2-sha256';

class PinHashError extends Error {
  readonly code = 'INVALID_PIN_HASH' as const;
  constructor(message: string) {
    super(message);
    this.name = 'CoreError';
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const b64urlEncode = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63);
    if (i + 1 < bytes.length) out += B64.charAt((n >> 6) & 63);
    if (i + 2 < bytes.length) out += B64.charAt(n & 63);
  }
  return out;
};

const b64urlDecode = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new PinHashError('bad base64url');
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of s) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
};

const derive = async (pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> => {
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations },
    key,
    HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
};

export const hashPin = async (
  pin: string,
  salt: Uint8Array,
  iterations: number = PIN_HASH_ITERATIONS,
): Promise<string> => {
  if (pin.length === 0) throw new PinHashError('PIN must not be empty');
  if (salt.length < MIN_SALT_BYTES) throw new PinHashError('salt must be at least 16 bytes');
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS) {
    throw new PinHashError('iterations must be an integer >= 100000');
  }
  const hash = await derive(pin, salt, iterations);
  return `${PREFIX}$${iterations}$${b64urlEncode(salt)}$${b64urlEncode(hash)}`;
};

export const parsePinHash = (
  stored: string,
): { iterations: number; salt: Uint8Array; hash: Uint8Array } => {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== PREFIX)
    throw new PinHashError('unrecognised PIN hash format');
  const [, itStr = '', saltStr = '', hashStr = ''] = parts;
  if (!/^[0-9]{1,9}$/.test(itStr)) throw new PinHashError('bad iterations');
  const iterations = Number(itStr);
  if (iterations < MIN_ITERATIONS) throw new PinHashError('iterations below 100000');
  const salt = b64urlDecode(saltStr);
  if (salt.length < MIN_SALT_BYTES) throw new PinHashError('salt shorter than 16 bytes');
  const hash = b64urlDecode(hashStr);
  if (hash.length !== HASH_BYTES) throw new PinHashError('hash must be 32 bytes');
  return { iterations, salt, hash };
};

export const verifyPin = async (pin: string, stored: string | null): Promise<boolean> => {
  if (stored === null) return false;
  try {
    const { iterations, salt, hash } = parsePinHash(stored);
    const actual = await derive(pin, salt, iterations);
    let diff = actual.length ^ hash.length;
    for (let i = 0; i < hash.length; i++) diff |= (actual[i] ?? 0) ^ (hash[i] ?? 0);
    return diff === 0;
  } catch {
    return false;
  }
};
