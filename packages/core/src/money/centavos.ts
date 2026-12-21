import { CoreError } from '../errors.js';

export type Centavos = number & { readonly __brand: 'Centavos' };
export type BasisPoints = number & { readonly __brand: 'BasisPoints' };

/** Brands a safe integer as centavos. Throws INVALID_MONEY otherwise. */
export const centavos = (n: number): Centavos => {
  if (!Number.isSafeInteger(n)) {
    throw new CoreError('INVALID_MONEY', `Not a safe integer amount of centavos: ${String(n)}`);
  }
  return n as Centavos;
};

export const bp = (n: number): BasisPoints => {
  if (!Number.isSafeInteger(n)) {
    throw new CoreError('INVALID_MONEY', `Not a safe integer number of basis points: ${String(n)}`);
  }
  return n as BasisPoints;
};

export const ZERO: Centavos = 0 as Centavos;

export const add = (a: Centavos, b: Centavos): Centavos => centavos(a + b);
export const sub = (a: Centavos, b: Centavos): Centavos => centavos(a - b);
export const neg = (a: Centavos): Centavos => centavos(-a);
export const sum = (xs: readonly Centavos[]): Centavos => xs.reduce((acc, x) => add(acc, x), ZERO);

export const mulQty = (c: Centavos, qty: number): Centavos => {
  if (!Number.isSafeInteger(qty)) {
    throw new CoreError('INVALID_MONEY', `Quantity must be a safe integer: ${String(qty)}`);
  }
  return centavos(c * qty);
};

const PESO_RE = /^₱?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** "1,234.50" / "₱99" / "120.5" -> centavos. Throws INVALID_MONEY on negatives, >2 dp, text. */
export const parsePesos = (s: string): Centavos => {
  const m = PESO_RE.exec(s.trim());
  if (!m) throw new CoreError('INVALID_MONEY', `Cannot parse pesos: "${s}"`);
  const whole = (m[1] ?? '').replace(/,/g, '');
  const frac = (m[2] ?? '').padEnd(2, '0');
  return centavos(Number(whole + frac));
};

export const formatPesos = (
  c: Centavos,
  opts: { thousands?: boolean; peso?: boolean } = {},
): string => {
  const { thousands = true, peso = false } = opts;
  const abs = BigInt(c) < 0n ? -BigInt(c) : BigInt(c);
  const digits = abs.toString().padStart(3, '0');
  let whole = digits.slice(0, -2);
  const frac = digits.slice(-2);
  if (thousands) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${c < 0 ? '-' : ''}${peso ? '₱' : ''}${whole}.${frac}`;
};
