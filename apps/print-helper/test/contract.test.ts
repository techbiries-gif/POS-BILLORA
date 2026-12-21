import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HELPER_API_VERSION,
  HELPER_NAME,
  HELPER_PORT,
  HelperError,
  HelperHello,
  HelperPrintRequest,
  HelperPrintResult,
  MAX_BODY_BYTES,
  MAX_PRINT_BYTES,
  PRINTER_FAULTS,
  PrinterStatusRequest,
  PrinterStatusResult,
  isHubOrigin,
  isPrivateHost,
} from '../contract/index.js';
import type { HelperStatus } from '../contract/index.js';

const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));

const origins = readJson('../contract/cases/origins.json') as {
  hubDomain: string;
  cases: { origin: string; expected: boolean }[];
};
const privateHosts = readJson('../contract/cases/private-hosts.json') as {
  host: string;
  expected: boolean;
}[];

const b64 = (n: number): string => Buffer.alloc(n, 7).toString('base64');
const UUID7 = '0190a5b2-7c3e-7f00-8a1b-0123456789ab';
const valid = {
  jobId: UUID7,
  printer: { host: '192.168.1.50', port: 9100 },
  bytesBase64: b64(10),
};

describe('constants', () => {
  it('exports', () => {
    expect(HELPER_PORT).toBe(9123);
    expect(HELPER_API_VERSION).toBe(1);
    expect(HELPER_NAME).toBe('pos-print-helper');
    expect(MAX_PRINT_BYTES).toBe(262144);
    expect(MAX_BODY_BYTES).toBe(409600);
    expect(PRINTER_FAULTS.options).toEqual([
      'offline',
      'paper_out',
      'cover_open',
      'timeout',
      'unknown',
    ]);
    const s: HelperStatus[] = ['present', 'absent', 'blocked', 'outdated'];
    expect(s).toHaveLength(4);
  });
});

describe('HelperPrintRequest', () => {
  it('accepts a valid request incl. UUIDv7 jobId', () => {
    expect(HelperPrintRequest.safeParse(valid).success).toBe(true);
  });
  it('rejects missing or malformed jobId', () => {
    const rest: Record<string, unknown> = { ...valid };
    delete rest['jobId'];
    expect(HelperPrintRequest.safeParse(rest).success).toBe(false);
    for (const jobId of ['', 'a b', 'x'.repeat(65), 'a/b', 'é']) {
      expect(HelperPrintRequest.safeParse({ ...valid, jobId }).success).toBe(false);
    }
  });
  it('rejects non-base64 bytes', () => {
    for (const bytesBase64 of [
      '',
      '!!!!',
      'abc',
      'ab=c',
      'YQ=',
      'YQ==YQ==',
      'YW Jj',
      'YQ',
      'a-b_',
    ]) {
      expect(HelperPrintRequest.safeParse({ ...valid, bytesBase64 }).success).toBe(false);
    }
    for (const bytesBase64 of ['YQ==', 'YWI=', 'YWJj']) {
      expect(HelperPrintRequest.safeParse({ ...valid, bytesBase64 }).success).toBe(true);
    }
  });
  it('rejects bad ports and hosts', () => {
    for (const port of [0, 65536, -1, 1.5, '9100']) {
      expect(
        HelperPrintRequest.safeParse({ ...valid, printer: { host: 'x.local', port } }).success,
      ).toBe(false);
    }
    for (const port of [1, 65535]) {
      expect(
        HelperPrintRequest.safeParse({ ...valid, printer: { host: 'x.local', port } }).success,
      ).toBe(true);
    }
    for (const host of ['', 'a'.repeat(254)]) {
      expect(
        HelperPrintRequest.safeParse({ ...valid, printer: { host, port: 9100 } }).success,
      ).toBe(false);
    }
  });
  it('enforces the 256 KiB decoded limit exactly', () => {
    expect(
      HelperPrintRequest.safeParse({ ...valid, bytesBase64: b64(MAX_PRINT_BYTES) }).success,
    ).toBe(true);
    expect(
      HelperPrintRequest.safeParse({ ...valid, bytesBase64: b64(MAX_PRINT_BYTES + 1) }).success,
    ).toBe(false);
    expect(
      HelperPrintRequest.safeParse({ ...valid, bytesBase64: b64(MAX_PRINT_BYTES + 2) }).success,
    ).toBe(false);
  });
});

describe('other schemas', () => {
  it('HelperHello', () => {
    const ok = { name: 'pos-print-helper', version: '0.1.0', apiVersion: 1, platform: 'linux' };
    expect(HelperHello.safeParse(ok).success).toBe(true);
    expect(HelperHello.safeParse({ ...ok, apiVersion: 2 }).success).toBe(false);
    expect(HelperHello.safeParse({ ...ok, platform: 'macos' }).success).toBe(false);
    expect(HelperHello.safeParse({ ...ok, name: 'x' }).success).toBe(false);
  });
  it('HelperPrintResult', () => {
    expect(
      HelperPrintResult.safeParse({ jobId: 'a', status: 'printed', duplicate: false }).success,
    ).toBe(true);
    expect(
      HelperPrintResult.safeParse({
        jobId: 'a',
        status: 'failed',
        fault: 'offline',
        duplicate: true,
      }).success,
    ).toBe(true);
    expect(
      HelperPrintResult.safeParse({ jobId: 'a', status: 'done', duplicate: false }).success,
    ).toBe(false);
    expect(
      HelperPrintResult.safeParse({
        jobId: 'a',
        status: 'failed',
        fault: 'smoke',
        duplicate: false,
      }).success,
    ).toBe(false);
  });
  it('PrinterStatusRequest / Result', () => {
    expect(
      PrinterStatusRequest.safeParse({ printer: { host: 'a.local', port: 9100 } }).success,
    ).toBe(true);
    expect(PrinterStatusRequest.safeParse({ printer: { host: 'a.local', port: 0 } }).success).toBe(
      false,
    );
    expect(PrinterStatusResult.safeParse({ ok: true }).success).toBe(true);
    expect(PrinterStatusResult.safeParse({ ok: false, fault: 'paper_out' }).success).toBe(true);
    expect(PrinterStatusResult.safeParse({ ok: false }).success).toBe(false);
  });
  it('HelperError', () => {
    for (const error of [
      'invalid_request',
      'printer_not_private',
      'origin_not_allowed',
      'not_found',
      'payload_too_large',
    ]) {
      expect(HelperError.safeParse({ error }).success).toBe(true);
    }
    expect(HelperError.safeParse({ error: 'boom' }).success).toBe(false);
  });
});

describe('isHubOrigin (shared cases)', () => {
  for (const c of origins.cases) {
    it(`${JSON.stringify(c.origin)} -> ${c.expected}`, () => {
      expect(isHubOrigin(c.origin, origins.hubDomain)).toBe(c.expected);
    });
  }
  it('escapes regex metacharacters in the hub domain', () => {
    expect(isHubOrigin('https://h-abc.hub.exampleXph', 'example.ph')).toBe(false);
    expect(isHubOrigin('https://h-abc.hub.a.b', 'a.b')).toBe(true);
  });
  it('empty hubDomain is always false', () => {
    expect(isHubOrigin('https://h-abc.hub.', '')).toBe(false);
    expect(isHubOrigin('https://h-abc.hub.example.ph', '')).toBe(false);
  });
});

describe('isPrivateHost (shared cases)', () => {
  for (const c of privateHosts) {
    it(`${JSON.stringify(c.host)} -> ${c.expected}`, () => {
      expect(isPrivateHost(c.host)).toBe(c.expected);
    });
  }
});
