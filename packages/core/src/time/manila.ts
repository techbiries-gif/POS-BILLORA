import { CoreError } from '../errors.js';

/** Asia/Manila is a fixed UTC+08:00 (no daylight saving). Shared by business-day and printing. */
export const PH_OFFSET_MS = 8 * 60 * 60 * 1000;

const p2 = (n: number): string => String(n).padStart(2, '0');

/**
 * An instant as Manila wall-clock text: 'YYYY-MM-DD HH:MM' or, with 'second', 'YYYY-MM-DD HH:MM:SS'.
 * Any ISO-8601 offset is accepted (`Z`, `+08:00`, ...); the result is always Manila time.
 */
export function formatManila(iso: string, precision: 'minute' | 'second'): string {
  const utc = Date.parse(iso);
  if (Number.isNaN(utc)) throw new CoreError('INVALID_MASTER_DATA', `Invalid timestamp: ${iso}`);
  const d = new Date(utc + PH_OFFSET_MS);
  const date = `${String(d.getUTCFullYear()).padStart(4, '0')}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  const hm = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  return precision === 'minute' ? `${date} ${hm}` : `${date} ${hm}:${p2(d.getUTCSeconds())}`;
}
