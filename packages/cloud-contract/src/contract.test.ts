import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hashEvent, validateEvent } from '@pos-base/core';
import { KNOWN_EVENT, KNOWN_EVENT_HASH } from '@pos-base/core/testing';
import {
  HubCredentialsSchema,
  MAX_PUSH_BATCH,
  MasterDataResponseSchema,
  PushResultSchema,
  TillReportSchema,
} from './index.js';

const fixture = (): Record<string, unknown> & { plus: Array<Record<string, unknown>> } =>
  JSON.parse(
    readFileSync(new URL('../fixtures/store-master.json', import.meta.url), 'utf8'),
  ) as never;

const creds = {
  supabaseUrl: 'https://abc.supabase.co',
  anonKey: 'anon',
  hubId: 'h',
  storeId: 's',
  businessId: 'b',
  hubEmail: 'hub@example.com',
  secret: 'shh',
  hostname: 'hub-1.local',
};

describe('MasterDataResponseSchema', () => {
  it('accepts the SQL-generated store-master fixture', () => {
    expect(MasterDataResponseSchema.safeParse(fixture()).success).toBe(true);
  });
  it('rejects a PLU with 9 prices', () => {
    const f = fixture();
    (f.plus[0]!['prices'] as unknown[]).pop();
    const r = MasterDataResponseSchema.safeParse(f);
    expect(r.success).toBe(false);
  });
  it("rejects taxClass 'vat_exempt'", () => {
    const f = fixture();
    f.plus[0]!['taxClass'] = 'vat_exempt';
    expect(MasterDataResponseSchema.safeParse(f).success).toBe(false);
  });
  it('accepts the unchanged form and rejects extra keys', () => {
    expect(MasterDataResponseSchema.safeParse({ unchanged: true, version: 3 }).success).toBe(true);
    expect(
      MasterDataResponseSchema.safeParse({ unchanged: true, version: 3, extra: 1 }).success,
    ).toBe(false);
    expect(MasterDataResponseSchema.safeParse({ unchanged: true }).success).toBe(false);
  });
});

describe('PushResultSchema', () => {
  it('accepts valid results', () => {
    expect(PushResultSchema.safeParse({ eventId: 'e', status: 'accepted' }).success).toBe(true);
    expect(
      PushResultSchema.safeParse({ eventId: 'e', status: 'rejected', reason: 'chain_break' })
        .success,
    ).toBe(true);
  });
  it("rejects status 'stored' and unknown reasons", () => {
    expect(PushResultSchema.safeParse({ eventId: 'e', status: 'stored' }).success).toBe(false);
    expect(
      PushResultSchema.safeParse({ eventId: 'e', status: 'rejected', reason: 'nope' }).success,
    ).toBe(false);
  });
  it('caps a batch at 500', () => {
    expect(MAX_PUSH_BATCH).toBe(500);
  });
});

describe('HubCredentialsSchema', () => {
  it('accepts complete credentials', () => {
    expect(HubCredentialsSchema.safeParse(creds).success).toBe(true);
  });
  it('rejects a missing secret, empty strings and a bad url', () => {
    const rest: Partial<typeof creds> = { ...creds };
    delete rest.secret;
    expect(HubCredentialsSchema.safeParse(rest).success).toBe(false);
    expect(HubCredentialsSchema.safeParse({ ...creds, hostname: '' }).success).toBe(false);
    expect(HubCredentialsSchema.safeParse({ ...creds, supabaseUrl: 'not a url' }).success).toBe(
      false,
    );
    expect(HubCredentialsSchema.safeParse({ ...creds, extra: 1 }).success).toBe(false);
  });
});

describe('KNOWN_EVENT vector', () => {
  it('validates and keeps its hash through a JSON round trip', () => {
    expect(validateEvent(KNOWN_EVENT).ok).toBe(true);
    const back = JSON.parse(JSON.stringify(KNOWN_EVENT)) as typeof KNOWN_EVENT;
    expect(hashEvent(back)).toBe(KNOWN_EVENT_HASH);
    expect(validateEvent(back).ok).toBe(true);
  });
});

describe('TillReportSchema', () => {
  const ok = {
    tillId: '00000000-0000-4000-8000-0000000000d1',
    hubContiguousSeq: 3,
    headSeq: 7,
    unsentSales: 2,
    lastSeenAt: '2026-12-10T12:30:00.000+08:00',
  };
  it('accepts a full report and one for a till the hub has not heard from', () => {
    expect(TillReportSchema.safeParse(ok).success).toBe(true);
    expect(
      TillReportSchema.safeParse({ ...ok, headSeq: null, unsentSales: null, lastSeenAt: null })
        .success,
    ).toBe(true);
  });
  it('rejects bad ids, negative or fractional seqs, loose timestamps and extra keys', () => {
    expect(TillReportSchema.safeParse({ ...ok, tillId: 'x' }).success).toBe(false);
    expect(TillReportSchema.safeParse({ ...ok, hubContiguousSeq: -1 }).success).toBe(false);
    expect(TillReportSchema.safeParse({ ...ok, headSeq: 1.5 }).success).toBe(false);
    expect(TillReportSchema.safeParse({ ...ok, lastSeenAt: 'yesterday' }).success).toBe(false);
    expect(TillReportSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
  it('accepts hash_mismatch as a push rejection reason', () => {
    expect(
      PushResultSchema.safeParse({ eventId: 'e', status: 'rejected', reason: 'hash_mismatch' })
        .success,
    ).toBe(true);
  });
  it('accepts till_retired as a push rejection reason', () => {
    expect(
      PushResultSchema.safeParse({ eventId: 'e', status: 'rejected', reason: 'till_retired' })
        .success,
    ).toBe(true);
  });
});
