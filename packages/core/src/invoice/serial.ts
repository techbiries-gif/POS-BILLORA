import { CoreError } from '../errors.js';

export type SeriesKind = 'invoice' | 'void' | 'refund' | 'training';

/** Zero-padded serial. Throws INVALID_MASTER_DATA if n is not a positive safe integer or exceeds width. */
export const formatSerial = (n: number, width: number): string => {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new CoreError('INVALID_MASTER_DATA', `Serial must be a positive integer: ${String(n)}`);
  }
  const s = String(n);
  if (s.length > width) {
    throw new CoreError('INVALID_MASTER_DATA', `Serial ${s} exceeds width ${String(width)}`);
  }
  return s.padStart(width, '0');
};

export const formatDocumentNo = (kind: SeriesKind, n: number, width: number): string =>
  kind === 'training' ? `T-${formatSerial(n, 6)}` : formatSerial(n, width);
