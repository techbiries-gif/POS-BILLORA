import { describe, it, expect } from 'vitest';
import {
  EventsRequestSchema,
  PrintRequestSchema,
  HelperPrintRequest,
  HelperPrintResult,
  PrinterStatusResult,
  PrintResolveRequestSchema,
  PrintDocSchema,
  EventsErrorSchema,
  PairErrorSchema,
  TillCursorSchema,
  TimeResponseSchema,
  PairRequestSchema,
  MasterResponseSchema,
} from '../src/contracts.js';
import { uuidv7 } from '../src/ids.js';
import { pairErrorMessage } from '../src/device/pairing.js';
import { classifyHubError, HubError } from '../src/sync/hubClient.js';
import { KNOWN_EVENT, sampleMaster } from '@pos-base/core/testing';

describe('Contracts', () => {
  describe('EventsRequest', () => {
    it('rejects 501 events', () => {
      const request = {
        events: Array(501).fill(KNOWN_EVENT),
      };
      const result = EventsRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });

    it('accepts 500 events', () => {
      const request = {
        events: Array(500).fill(KNOWN_EVENT),
      };
      const result = EventsRequestSchema.safeParse(request);
      expect(result.success).toBe(true);
    });

    it('rejects an event failing validateEvent', () => {
      const badEvent = {
        ...KNOWN_EVENT,
        seq: -1, // Invalid: must be >= 1
      };
      const request = {
        events: [badEvent],
      };
      const result = EventsRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });
  });

  describe('PrintRequest', () => {
    it('rejects without jobId', () => {
      const request = {
        sourceEventId: null,
        doc: [],
        kickDrawer: false,
      };
      const result = PrintRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });

    it('accepts with a UUID jobId', () => {
      const request = {
        jobId: uuidv7(),
        sourceEventId: null,
        doc: [],
        kickDrawer: false,
      };
      const result = PrintRequestSchema.safeParse(request);
      expect(result.success).toBe(true);
    });

    it('rejects a jobId that is not a UUID (the hub says 400)', () => {
      const request = { jobId: '12345', sourceEventId: null, doc: [], kickDrawer: false };
      expect(PrintRequestSchema.safeParse(request).success).toBe(false);
    });

    it('rejects doc blocks with unknown keys or kinds (strict PrintDocSchema)', () => {
      expect(PrintDocSchema.safeParse([{ kind: 'text', text: 'x', extra: 1 }]).success).toBe(false);
      expect(PrintDocSchema.safeParse([{ kind: 'qr', data: 'x' }]).success).toBe(false);
      expect(PrintDocSchema.safeParse([{ kind: 'text', text: 'x' }, { kind: 'cut' }]).success).toBe(
        true,
      );
    });

    it('rejects more than 2000 blocks', () => {
      expect(PrintDocSchema.safeParse(Array(2001).fill({ kind: 'cut' })).success).toBe(false);
    });
  });

  describe('PrintResolveRequest', () => {
    const ok = { action: 'reprint', supervisorId: 'u1', supervisorPin: '1234' };
    it('accepts a 4 to 8 digit PIN', () => {
      expect(PrintResolveRequestSchema.safeParse(ok).success).toBe(true);
      expect(
        PrintResolveRequestSchema.safeParse({ ...ok, supervisorPin: '12345678' }).success,
      ).toBe(true);
    });
    it('rejects short, long and non-numeric PINs', () => {
      for (const supervisorPin of ['123', '123456789', '12a4', ''])
        expect(PrintResolveRequestSchema.safeParse({ ...ok, supervisorPin }).success).toBe(false);
    });
  });

  describe('Hub error bodies', () => {
    it('EventsError covers conflict, invalid_event, wrong_till and till_revoked', () => {
      for (const body of [
        { error: 'event_conflict', eventId: 'e1' },
        { error: 'seq_conflict', eventId: 'e1' },
        { error: 'invalid_event', eventId: 'e1', issues: ['bad'] },
        { error: 'wrong_till' },
        { error: 'till_revoked' },
      ])
        expect(EventsErrorSchema.safeParse(body).success).toBe(true);
      expect(EventsErrorSchema.safeParse({ error: 'unauthorized' }).success).toBe(false);
    });
    it('PairError is one object with the three codes', () => {
      for (const error of ['pairing_code_invalid', 'pairing_code_expired', 'too_many_attempts'])
        expect(PairErrorSchema.safeParse({ error }).success).toBe(true);
      expect(PairErrorSchema.safeParse({ error: 'nope' }).success).toBe(false);
    });
    it('TillCursor allows at most 100 missing seqs', () => {
      const c = { hubContiguousSeq: 1, cloudAckedSeq: 1 };
      expect(
        TillCursorSchema.safeParse({ ...c, missing: Array.from({ length: 100 }, (_, i) => i) })
          .success,
      ).toBe(true);
      expect(
        TillCursorSchema.safeParse({ ...c, missing: Array.from({ length: 101 }, (_, i) => i) })
          .success,
      ).toBe(false);
    });
  });

  describe('Helper results', () => {
    it('HelperPrintRequest jobId is 1-64 of [A-Za-z0-9-]', () => {
      const base = { printer: { host: '192.168.1.50', port: 9100 }, bytesBase64: 'SGVsbG8=' };
      expect(HelperPrintRequest.safeParse({ ...base, jobId: uuidv7() }).success).toBe(true);
      expect(HelperPrintRequest.safeParse({ ...base, jobId: 'a'.repeat(65) }).success).toBe(false);
      expect(HelperPrintRequest.safeParse({ ...base, jobId: 'a_b' }).success).toBe(false);
      expect(HelperPrintRequest.safeParse({ ...base, jobId: '' }).success).toBe(false);
    });
    it('PrinterStatusResult is discriminated on ok', () => {
      expect(PrinterStatusResult.safeParse({ ok: true }).success).toBe(true);
      expect(PrinterStatusResult.safeParse({ ok: false, fault: 'paper_out' }).success).toBe(true);
      expect(PrinterStatusResult.safeParse({ ok: false }).success).toBe(false);
    });
    it('HelperPrintResult needs duplicate', () => {
      expect(HelperPrintResult.safeParse({ jobId: 'a', status: 'printed' }).success).toBe(false);
      expect(
        HelperPrintResult.safeParse({ jobId: 'a', status: 'printed', duplicate: false }).success,
      ).toBe(true);
    });
  });

  describe('HelperPrintRequest', () => {
    it('rejects port 0', () => {
      const request = {
        jobId: '12345',
        printer: { host: '127.0.0.1', port: 0 },
        bytesBase64: 'SGVsbG8=', // "Hello" in base64
      };
      const result = HelperPrintRequest.safeParse(request);
      expect(result.success).toBe(false);
    });

    it('rejects non-base64', () => {
      const request = {
        jobId: '12345',
        printer: { host: '127.0.0.1', port: 9100 },
        bytesBase64: 'Not valid base64!!!',
      };
      const result = HelperPrintRequest.safeParse(request);
      expect(result.success).toBe(false);
    });

    it('accepts valid base64 ≤ 256 KiB', () => {
      const request = {
        jobId: '12345',
        printer: { host: '127.0.0.1', port: 9100 },
        bytesBase64: 'SGVsbG8=', // "Hello" in base64, 5 bytes decoded
      };
      const result = HelperPrintRequest.safeParse(request);
      expect(result.success).toBe(true);
    });

    it('rejects base64 > 256 KiB decoded', () => {
      // 256 KiB = 262144 bytes; in base64 that's ~349,528 characters
      const largeBase64 = Buffer.alloc(256 * 1024 + 1).toString('base64');
      const request = {
        jobId: '12345',
        printer: { host: '127.0.0.1', port: 9100 },
        bytesBase64: largeBase64,
      };
      const result = HelperPrintRequest.safeParse(request);
      expect(result.success).toBe(false);
    });
  });

  describe('Sample round-trip parsing', () => {
    it('parses KNOWN_EVENT', () => {
      const request = {
        events: [KNOWN_EVENT],
      };
      const result = EventsRequestSchema.safeParse(request);
      expect(result.success).toBe(true);
    });

    it('parses sampleMaster in MasterResponse', () => {
      const master = sampleMaster();
      const response = {
        version: 1,
        snapshot: master,
      };
      const result = MasterResponseSchema.safeParse(response);
      expect(result.success).toBe(true);
    });

    it('round-trips TillCursor', () => {
      const cursor = {
        hubContiguousSeq: 100,
        cloudAckedSeq: 95,
        missing: [10, 20, 30],
      };
      const result = TillCursorSchema.safeParse(cursor);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(cursor);
      }
    });

    it('round-trips TimeResponse', () => {
      const response = {
        now: '2026-12-07T12:30:45.123Z',
        clockSynced: true,
        hubId: 'h-abc123',
        apiVersion: 1,
        minHelperVersion: '1.0.0',
      };
      const result = TimeResponseSchema.safeParse(response);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(response);
      }
    });

    it('round-trips PairRequest', () => {
      const request = {
        pairingCode: 'ABC123',
        deviceLabel: 'Till 1',
      };
      const result = PairRequestSchema.safeParse(request);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(request);
      }
    });
  });
});

describe('classifyHubError (real hub error bodies)', () => {
  it.each([
    [409, { error: 'event_conflict', eventId: 'e1' }, 'conflict'],
    [409, { error: 'seq_conflict', eventId: 'e1' }, 'conflict'],
    [422, { error: 'invalid_event', eventId: 'e1', issues: ['x'] }, 'invalid'],
    [403, { error: 'wrong_till' }, 'wrong_till'],
    [401, { error: 'till_revoked' }, 'revoked'],
    [401, { error: 'unauthorized' }, 'unauthorized'],
    [403, { error: 'pairing_code_invalid' }, 'pair'],
    [403, { error: 'pairing_code_expired' }, 'pair'],
    [429, { error: 'too_many_attempts' }, 'pair'],
    [400, { error: 'invalid_request' }, 'unknown'],
    [500, 'oops', 'unknown'],
  ])('%s %j -> %s', (status, body, kind) => {
    expect(classifyHubError(new HubError(status, body)).kind).toBe(kind);
  });
});

describe('pairErrorMessage (real hub pair errors)', () => {
  it.each([
    [403, { error: 'pairing_code_invalid' }, /not recognised/],
    [403, { error: 'pairing_code_expired' }, /expired/],
    [429, { error: 'too_many_attempts' }, /Too many attempts/],
    [400, { error: 'invalid_request' }, /check the code and name/],
    [
      409,
      { error: 'till_in_use' },
      /still in use on another device.*retire this till in the back office and set up a new till/,
    ],
  ])('%s %j', (status, body, text) => {
    expect(pairErrorMessage(new HubError(status, body))).toMatch(text);
  });
});
