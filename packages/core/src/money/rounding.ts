import { CoreError } from '../errors.js';
import { centavos, type BasisPoints, type Centavos } from './centavos.js';

export type RoundingMode = 'truncate' | 'half-up';

const roundBig = (num: bigint, den: bigint, mode: RoundingMode): Centavos => {
  const negative = num < 0n;
  const absNum = negative ? -num : num;
  let q = absNum / den; // truncation toward zero on the magnitude
  if (mode === 'half-up' && (absNum % den) * 2n >= den) q += 1n; // half away from zero
  const result = negative ? -q : q;
  return centavos(Number(result));
};

const toBigInt = (n: number, what: string): bigint => {
  if (!Number.isInteger(n)) {
    throw new CoreError('INVALID_MONEY', `${what} must be an integer: ${String(n)}`);
  }
  return BigInt(n);
};

/** Integer division with rounding mode. Truncate is toward zero; half-up is half away from zero. */
export const roundCentavos = (
  numerator: number,
  denominator: number,
  mode: RoundingMode,
): Centavos => {
  if (!Number.isInteger(denominator) || denominator <= 0) {
    throw new CoreError(
      'INVALID_MONEY',
      `Denominator must be a positive integer: ${String(denominator)}`,
    );
  }
  const num = toBigInt(numerator, 'Numerator');
  return roundBig(num, BigInt(denominator), mode);
};

/** round(amount x bp / 10000), exact via BigInt. */
export const applyBp = (amount: Centavos, rateBp: BasisPoints, mode: RoundingMode): Centavos =>
  roundBig(BigInt(amount) * BigInt(rateBp), 10000n, mode);

/** round(gross x 10000 / (10000 + rateBp)), exact via BigInt. */
export const exclusiveOf = (gross: Centavos, rateBp: BasisPoints, mode: RoundingMode): Centavos => {
  const den = 10000n + BigInt(rateBp);
  if (den <= 0n) throw new CoreError('INVALID_MONEY', `Invalid rate: ${String(rateBp)}`);
  return roundBig(BigInt(gross) * 10000n, den, mode);
};
