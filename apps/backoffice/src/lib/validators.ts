import { z } from 'zod';

/** TIN: nine digits, with or without dashes. Parses to the bare nine digits. */
export const tinSchema = z
  .string()
  .trim()
  .regex(/^(\d{9}|\d{3}-\d{3}-\d{3})$/, 'TIN must be 9 digits, like 123-456-789')
  .transform((v) => v.replaceAll('-', ''));

export const branchCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{3,5}$/, 'Branch code must be 3 to 5 digits');

export function formatTin(digits: string): string {
  return /^\d{9}$/.test(digits)
    ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
    : digits;
}

/** "12.5" -> 1250. Integer maths only; null when not 0-100 with up to 2 decimals. */
export function percentToBp(input: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return bp <= 10000 ? bp : null;
}

/** 1250 -> "12.5", 1200 -> "12", 7 -> "0.07". */
export function bpToPercent(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
