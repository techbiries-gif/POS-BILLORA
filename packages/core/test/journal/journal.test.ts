import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  canonicalJson,
  EVENT_TYPES,
  GENESIS_HASH,
  hashEvent,
  makeEvent,
  sealEvent,
  validateEvent,
  verifyChain,
  type EnvelopeArgs,
  type JournalEvent,
} from '../../src/index.js';
import { KNOWN_EVENT, KNOWN_EVENT_HASH } from '../../src/testing/index.js';

const env = (n: number): EnvelopeArgs => ({
  eventId: `0189-${String(n)}`,
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  occurredAt: '2026-12-05T12:00:00.000+08:00',
  businessDate: '2026-12-05',
  actorId: 'user-1001',
  training: false,
});
const sealed = (n = 3): JournalEvent[] => {
  const out: JournalEvent[] = [];
  for (let i = 1; i <= n; i++) {
    const prev = out[out.length - 1] ?? null;
    out.push(
      i === 2
        ? sealEvent(
            prev,
            makeEvent('sale.completed', structuredClone(KNOWN_EVENT.payload) as never, env(i)),
          )
        : sealEvent(prev, makeEvent('drawer.opened', { reason: 'no-sale' }, env(i))),
    );
  }
  return out;
};
const clone = (es: JournalEvent[]): JournalEvent[] => structuredClone(es);
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

describe('canonicalJson', () => {
  it('sorts keys, no whitespace', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
  it('encodes scalars', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson('a"b')).toBe('"a\\"b"');
    expect(canonicalJson([true, false, 0, -5])).toBe('[true,false,0,-5]');
  });
  it('throws on undefined, NaN, Infinity and exotic values', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(TypeError);
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson([NaN])).toThrow(TypeError);
    expect(() => canonicalJson({ a: Infinity })).toThrow(TypeError);
    expect(() => canonicalJson({ a: -Infinity })).toThrow(TypeError);
    expect(() => canonicalJson(new Map())).toThrow(TypeError);
    expect(() => canonicalJson(new Date(0))).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
    expect(() => canonicalJson(1n)).toThrow(TypeError);
  });
});

describe('sealEvent / verifyChain', () => {
  it('seals three events with seq 1,2,3 and chained prevHash', () => {
    const es = sealed();
    expect(es.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(es[0]?.prevHash).toBe(GENESIS_HASH);
    expect(GENESIS_HASH).toBe('0'.repeat(64));
    expect(es[1]?.prevHash).toBe(es[0]?.hash);
    expect(es[2]?.prevHash).toBe(es[1]?.hash);
    expect(verifyChain(es)).toEqual({ ok: true });
    expect(verifyChain([])).toEqual({ ok: true });
  });
  it('detects a mutated payload (totalDue of event 2)', () => {
    const es = clone(sealed());
    const e = es[1];
    if (e?.type !== 'sale.completed') throw new Error('fixture');
    (e.payload.invoice.totals as { totalDue: number }).totalDue = 1;
    expect(verifyChain(es)).toEqual({ ok: false, index: 1, reason: 'hash' });
  });
  it('detects a dropped event as seq', () => {
    const es = sealed();
    expect(verifyChain([es[0] as JournalEvent, es[2] as JournalEvent])).toEqual({
      ok: false,
      index: 1,
      reason: 'seq',
    });
  });
  it('detects swapped tillId', () => {
    const es = clone(sealed());
    (es[1] as { tillId: string }).tillId = 'till-2';
    expect(verifyChain(es)).toEqual({ ok: false, index: 1, reason: 'till' });
  });
  it('detects reordering as seq at the first out-of-place index', () => {
    const es = sealed();
    expect(verifyChain([es[0], es[2], es[1]] as JournalEvent[])).toEqual({
      ok: false,
      index: 1,
      reason: 'seq',
    });
  });
  it('detects stale prevHash after a rehashed event', () => {
    const es = clone(sealed());
    const e1 = es[0] as { training: boolean; hash: string };
    e1.training = true;
    e1.hash = hashEvent(es[0] as JournalEvent);
    expect(verifyChain(es)).toEqual({ ok: false, index: 1, reason: 'prevHash' });
  });
  it('flipping training on a sealed event breaks its hash', () => {
    const es = clone(sealed(1));
    (es[0] as { training: boolean }).training = true;
    expect(verifyChain(es)).toEqual({ ok: false, index: 0, reason: 'hash' });
  });
  it('requires GENESIS for seq 1 but allows verifying a suffix', () => {
    const es = sealed();
    expect(verifyChain(es.slice(1))).toEqual({ ok: true });
    const bad = clone(sealed(1));
    (bad[0] as { prevHash: string }).prevHash = 'a'.repeat(64);
    expect(verifyChain(bad)).toEqual({ ok: false, index: 0, reason: 'prevHash' });
  });
  it('makeEvent produces an unsealed envelope', () => {
    const u = makeEvent('training.started', { supervisorId: 'user-2001' }, env(1));
    expect(u).toMatchObject({ type: 'training.started', schemaVersion: 1 });
    expect('seq' in u).toBe(false);
    expect(EVENT_TYPES).toHaveLength(15);
  });
});

describe('validateEvent', () => {
  it('accepts a sealed event', () => {
    const e = sealed(1)[0] as JournalEvent;
    expect(validateEvent(e)).toEqual({ ok: true, event: e });
  });
  it('rejects an unknown type', () => {
    const e = { ...sealed(1)[0], type: 'nope' };
    const r = validateEvent(e);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join('|')).toContain('type: unknown event type "nope"');
  });
  it('rejects seq 0', () => {
    const r = validateEvent({ ...sealed(1)[0], seq: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toContain('seq: must be an integer >= 1');
  });
  it('rejects a tampered hash', () => {
    const r = validateEvent({ ...sealed(1)[0], hash: 'f'.repeat(64) });
    expect(r).toEqual({ ok: false, issues: ['hash: does not match the event contents'] });
  });
  it('rejects bad shapes with readable issues', () => {
    expect(validateEvent(null)).toEqual({ ok: false, issues: ['event: must be an object'] });
    const r = validateEvent({
      ...sealed(1)[0],
      tillId: '',
      businessDate: '12/05/2026',
      occurredAt: 'yesterday',
      training: 'no',
      payload: [],
      schemaVersion: 2,
      hash: 'xyz',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues).toEqual([
        'tillId: must be a non-empty string',
        'schemaVersion: must be 1',
        'occurredAt: must be an ISO timestamp with offset',
        'businessDate: must be YYYY-MM-DD',
        'training: must be a boolean',
        'payload: must be an object',
        'hash: must be 64 lowercase hex chars',
      ]);
    }
  });
  it('enforces seq 1 <=> GENESIS prevHash', () => {
    const e2 = sealed(2)[1] as JournalEvent;
    const a = validateEvent({ ...e2, prevHash: GENESIS_HASH });
    expect(a.ok).toBe(false);
    const e1 = { ...(sealed(1)[0] as JournalEvent), prevHash: 'a'.repeat(64) };
    const b = validateEvent(e1);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.issues).toContain('prevHash: must be GENESIS_HASH exactly when seq is 1');
  });
  it('reports non-canonicalisable payloads instead of throwing', () => {
    const e = { ...sealed(1)[0], payload: { reason: undefined } };
    const r = validateEvent(e);
    expect(r.ok).toBe(false);
  });
});

describe('known-answer vector', () => {
  it('pins the KNOWN_EVENT hash', () => {
    expect(KNOWN_EVENT_HASH).toMatch(/^[0-9a-f]{64}$/);
    const rest: Record<string, unknown> = { ...KNOWN_EVENT };
    delete rest['hash'];
    expect(hashEvent(rest as Omit<JournalEvent, 'hash'>)).toBe(KNOWN_EVENT_HASH);
    expect(KNOWN_EVENT.hash).toBe(KNOWN_EVENT_HASH);
    expect(validateEvent(KNOWN_EVENT).ok).toBe(true);
    expect(verifyChain([KNOWN_EVENT])).toEqual({ ok: true });
  });
  it('cross-checks noble sha-256 against node:crypto', () => {
    expect(sha(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }))).toBe(
      createHash('sha256').update('{"a":[2,{"c":2,"d":1}],"b":1}').digest('hex'),
    );
    const rest: Record<string, unknown> = { ...KNOWN_EVENT };
    delete rest['hash'];
    expect(sha(canonicalJson(rest))).toBe(KNOWN_EVENT_HASH);
  });
});
