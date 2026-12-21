import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalJson, hashEvent, verifyChain } from '@pos-base/core';
import { buildVectors, renderTest } from '../test-support/event-hash-vectors.ts';

const TARGET = new URL('../tests/075_event_hash.test.sql', import.meta.url);

describe('cloud event-hash vectors (generated from core)', () => {
  it('075_event_hash.test.sql is up to date with core', () => {
    const rendered = renderTest();
    if (process.env['UPDATE_EVENT_HASH_VECTORS'] === '1') writeFileSync(TARGET, rendered);
    expect(
      readFileSync(TARGET, 'utf8'),
      'stale: run pnpm --filter @pos-base/supabase gen:event-hash-vectors',
    ).toBe(rendered);
  });

  it('the vectors are valid core chains and exercise the awkward cases', () => {
    const v = buildVectors();
    expect(verifyChain(v.main)).toEqual({ ok: true });
    expect(v.main.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'sale.completed',
        'line.voided',
        'invoice.voided',
        'refund.issued',
        'reading.x',
        'reading.z',
        'drawer.opened',
        'till.retired',
      ]),
    );
    const text = JSON.stringify(v.main);
    for (const s of ['Peña', '₱', 'scPwd', '123456789012', 'null']) expect(text).toContain(s);
    expect(text).toContain('"qty":0,');
    for (const e of v.main) expect(hashEvent(e)).toBe(e.hash);
    expect(hashEvent(v.gapOther2)).toBe(v.gapOther2.hash);
    expect(hashEvent(v.wrongPrev2)).toBe(v.wrongPrev2.hash);
    expect(v.gapOther2.hash).not.toBe(v.gap[1]?.hash);
    expect(
      canonicalJson(v.canonical[2]?.value).startsWith(
        '{"":5,"B":4,"a":3,"a1":7,"ab":6,"\u{10000}":1',
      ),
    ).toBe(true);
  });
});
