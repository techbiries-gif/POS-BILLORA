// Helper contract. Imported by the till (a browser app): no `node:` imports at runtime,
// no `Buffer`. Only a type import from escpos-transport.
import { z } from 'zod';
import type { PrinterFault } from '@pos-base/escpos-transport';

export const HELPER_PORT = 9123;
export const HELPER_API_VERSION = 1;
export const HELPER_NAME = 'pos-print-helper';
/** Largest decoded print job. */
export const MAX_PRINT_BYTES = 256 * 1024;
/** Largest accepted HTTP request body (base64 of 256 KiB is ~342 KiB, plus JSON). */
export const MAX_BODY_BYTES = 400 * 1024;

/** The till's probe result for the helper. */
export type HelperStatus = 'present' | 'absent' | 'blocked' | 'outdated';

export const PRINTER_FAULTS = z.enum(['offline', 'paper_out', 'cover_open', 'timeout', 'unknown']);

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
// Compile-time check: PRINTER_FAULTS matches escpos-transport's PrinterFault exactly, both ways.
const _faultsMatch: Equals<z.infer<typeof PRINTER_FAULTS>, PrinterFault> = true;
void _faultsMatch;

export const HelperHello = z.object({
  name: z.literal(HELPER_NAME),
  version: z.string().min(1),
  apiVersion: z.literal(HELPER_API_VERSION),
  platform: z.enum(['windows', 'linux', 'android']),
});
export type HelperHello = z.infer<typeof HelperHello>;

export const PrinterTarget = z.object({
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
});
export type PrinterTarget = z.infer<typeof PrinterTarget>;

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Decoded size of a strict padded base64 string, or -1 if it is not valid. */
function base64DecodedSize(s: string): number {
  if (s.length === 0 || s.length % 4 !== 0 || !BASE64_RE.test(s)) return -1;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - pad;
}

export const HelperPrintRequest = z.object({
  jobId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9-]+$/),
  printer: PrinterTarget,
  bytesBase64: z
    .string()
    .refine((s) => base64DecodedSize(s) > 0, { message: 'invalid base64' })
    .refine((s) => base64DecodedSize(s) <= MAX_PRINT_BYTES, { message: 'payload too large' }),
});
export type HelperPrintRequest = z.infer<typeof HelperPrintRequest>;

export const HelperPrintResult = z.object({
  jobId: z.string(),
  status: z.enum(['printed', 'failed', 'uncertain']),
  fault: PRINTER_FAULTS.optional(),
  duplicate: z.boolean(),
});
export type HelperPrintResult = z.infer<typeof HelperPrintResult>;

export const PrinterStatusRequest = z.object({ printer: PrinterTarget });
export type PrinterStatusRequest = z.infer<typeof PrinterStatusRequest>;

export const PrinterStatusResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), fault: PRINTER_FAULTS }),
]);
export type PrinterStatusResult = z.infer<typeof PrinterStatusResult>;

export const HelperError = z.object({
  error: z.enum([
    'invalid_request',
    'printer_not_private',
    'origin_not_allowed',
    'not_found',
    'payload_too_large',
    'internal_error',
  ]),
});
export type HelperError = z.infer<typeof HelperError>;

/** True only for `https://h-<id>.hub.<hubDomain>`: lowercase, no port, path or trailing slash. */
export function isHubOrigin(origin: string, hubDomain: string): boolean {
  if (hubDomain === '') return false;
  const escaped = hubDomain.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  return new RegExp(`^https://h-[a-z0-9]+\\.hub\\.${escaped}$`).test(origin);
}

// The rule lives in @pos-base/core so the back office validates printer hosts identically.
export { isPrivateHost } from '@pos-base/core';
