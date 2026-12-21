import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { KNOWN_EVENT, sampleMaster } from '@pos-base/core/testing';
import * as core from '@pos-base/core';
import {
  EventsRequestSchema,
  EventsResponseSchema,
  EventsErrorSchema,
  HelperInfoSchema,
  HUB_API_VERSION,
  InvoiceLookupResponseSchema,
  MAX_EVENTS_PAGE,
  MasterResponseSchema,
  PairErrorSchema,
  PairRequestSchema,
  PairResponseSchema,
  PrintJobStatusSchema,
  PrintRequestSchema,
  PrintResolveRequestSchema,
  StatusResponseSchema,
  TillCursorSchema,
  TillEventsPageSchema,
  TimeResponseSchema,
  ApiErrorSchema,
  type PrintDoc,
} from '../contract/index.js';

const JOB = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const doc: PrintDoc = [
  { kind: 'text', text: 'HELLO', align: 'center', bold: true, size: 'double' },
  { kind: 'row', left: 'A', right: '1.00' },
  { kind: 'rule', char: '=' },
  { kind: 'feed', lines: 3 },
  { kind: 'cut' },
  { kind: 'drawer' },
];
const cursor = { hubContiguousSeq: 3, cloudAckedSeq: 1, missing: [5, 6] };

describe('contract schemas', () => {
  it('rejects 501 events, accepts 1', () => {
    const many = Array.from({ length: 501 }, () => KNOWN_EVENT);
    expect(EventsRequestSchema.safeParse({ events: many }).success).toBe(false);
    expect(EventsRequestSchema.safeParse({ events: [KNOWN_EVENT] }).success).toBe(true);
  });

  it('rejects PrintRequest without jobId or with bad jobId', () => {
    const base = { sourceEventId: null, doc, kickDrawer: false };
    expect(PrintRequestSchema.safeParse(base).success).toBe(false);
    expect(PrintRequestSchema.safeParse({ ...base, jobId: 'nope' }).success).toBe(false);
    expect(PrintRequestSchema.safeParse({ ...base, jobId: JOB }).success).toBe(true);
  });

  it('rejects an event failing validateEvent, with core issues', () => {
    const bad = { ...KNOWN_EVENT, hash: 'f'.repeat(64) };
    const r = EventsRequestSchema.safeParse({ events: [bad] });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.length).toBeGreaterThan(0);
  });

  it('rejects malformed print docs', () => {
    const req = (d: unknown) =>
      PrintRequestSchema.safeParse({ jobId: JOB, sourceEventId: 'e', doc: d, kickDrawer: true });
    expect(req([{ kind: 'bogus' }]).success).toBe(false);
    expect(req([{ kind: 'feed', lines: -1 }]).success).toBe(false);
    expect(req(Array.from({ length: 2001 }, () => ({ kind: 'cut' }))).success).toBe(false);
    expect(req(doc).success).toBe(true);
  });

  it('round-trips a sample of each type', () => {
    const identity = {
      tillId: 'till-1',
      storeId: 'store-1',
      businessId: 'biz-1',
      min: '123456789',
      hubId: 'hub1',
      hubOrigin: 'https://h-hub1.hub.example.test',
    };
    const samples: Array<[{ parse: (x: unknown) => unknown }, unknown]> = [
      [
        TimeResponseSchema,
        {
          now: '2026-12-05T10:00:00+08:00',
          clockSynced: true,
          hubId: 'hub1',
          apiVersion: HUB_API_VERSION,
          minHelperVersion: '1.0.0',
        },
      ],
      [PairRequestSchema, { pairingCode: 'ABCD-EFGH', deviceLabel: 'Till 1 iPad' }],
      [PairResponseSchema, { tillToken: 'tok', identity }],
      [EventsRequestSchema, { events: [KNOWN_EVENT] }],
      [
        EventsResponseSchema,
        { results: [{ eventId: KNOWN_EVENT.eventId, status: 'stored' }], cursor },
      ],
      [TillCursorSchema, cursor],
      [TillEventsPageSchema, { events: [KNOWN_EVENT], nextAfterSeq: null }],
      [MasterResponseSchema, { version: 4, snapshot: sampleMaster() }],
      [InvoiceLookupResponseSchema, { sale: KNOWN_EVENT, adjustments: [] }],
      [PrintRequestSchema, { jobId: JOB, sourceEventId: null, doc, kickDrawer: true }],
      [
        PrintJobStatusSchema,
        { jobId: JOB, state: 'needs_attention', fault: 'paper_out', kicked: false },
      ],
      [PrintJobStatusSchema, { jobId: JOB, state: 'printed', kicked: true }],
      [
        PrintResolveRequestSchema,
        { action: 'reprint', supervisorId: 'user-2001', supervisorPin: '1470' },
      ],
      [
        HelperInfoSchema,
        {
          minVersion: '1.0.0',
          downloads: [
            {
              platform: 'windows',
              version: '1.0.0',
              url: '/downloads/x.exe',
              sha256: 'a'.repeat(64),
            },
          ],
        },
      ],
      [
        StatusResponseSchema,
        {
          hubId: 'hub1',
          version: '0.0.1',
          hostname: 'hub',
          certNotAfter: null,
          clockSynced: true,
          cloud: { lastOkAt: null, pendingEvents: 0, lastError: null },
          printers: [{ id: 'printer-1', state: 'needs_attention', fault: 'cover_open' }],
          tills: [
            {
              id: 'till-1',
              lastSeenAt: null,
              cursor,
              openGaps: 2,
              skewSeconds: null,
              skewWarning: false,
            },
          ],
          alerts: [{ kind: 'gap', detail: 'x', createdAt: '2026-12-05T10:00:00+08:00' }],
        },
      ],
      [PairErrorSchema, { error: 'too_many_attempts' }],
      [EventsErrorSchema, { error: 'invalid_event', eventId: 'e', issues: ['a'] }],
      [EventsErrorSchema, { error: 'seq_conflict', eventId: 'e' }],
      [EventsErrorSchema, { error: 'wrong_till' }],
      [ApiErrorSchema, { error: 'x', message: 'y' }],
    ];
    for (const [schema, sample] of samples) expect(schema.parse(sample)).toEqual(sample);
    expect(MAX_EVENTS_PAGE).toBe(1000);
  });

  it('rejects bad pin / wrong apiVersion / long missing list', () => {
    expect(
      PrintResolveRequestSchema.safeParse({
        action: 'reprint',
        supervisorId: 'u',
        supervisorPin: 'abc',
      }).success,
    ).toBe(false);
    expect(
      TimeResponseSchema.safeParse({
        now: 'x',
        clockSynced: true,
        hubId: 'h',
        apiVersion: 2,
        minHelperVersion: '1',
      }).success,
    ).toBe(false);
    expect(
      TillCursorSchema.safeParse({
        ...cursor,
        missing: Array.from({ length: 101 }, (_, i) => i + 1),
      }).success,
    ).toBe(false);
  });
});

describe('contract source', () => {
  it('declares no interface and no type duplicating a core export', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../contract/index.ts', import.meta.url)),
      'utf8',
    );
    expect(src).not.toMatch(/^\s*(export\s+)?interface\s/m);
    const coreNames = new Set([
      ...Object.keys(core),
      'JournalEvent',
      'JournalEnvelope',
      'MasterDataSnapshot',
      'StoreMasterData',
      'PrintDoc',
      'PrintBlock',
      'PrinterRecord',
      'StaffUser',
      'TillRegistration',
      'IsoTimestamp',
      'EventId',
      'TillId',
      'StoreId',
      'BusinessId',
      'UserId',
    ]);
    const declared = [
      ...src.matchAll(/^\s*(?:export\s+)?type\s+([A-Za-z0-9_]+)\s*(?:<[^=]*>)?\s*=/gm),
    ].map((m) => m[1]!);
    expect(declared.filter((n) => coreNames.has(n))).toEqual([]);
  });
});
