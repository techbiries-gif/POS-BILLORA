import { describe, it, expect } from 'vitest';
import {
  applyEvent,
  computeXReading,
  CoreError,
  EVENT_TYPES,
  foldTillState,
  isTerminalEvent,
  makeEvent,
  renderJournalText,
  sealEvent,
  TERMINAL_EVENT_TYPE,
  validateEvent,
  verifyChain,
  type JournalEvent,
} from '../../src/index.js';
import { printDocFor } from '../../src/receipts/print-doc-for.js';
import { sampleMaster } from '../../src/testing/index.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const TO = '2026-12-05T23:00:00.000+08:00';

const withRetired = (): {
  before: JournalEvent[];
  after: JournalEvent[];
  retired: JournalEvent;
} => {
  const { events, env } = fixtureDay();
  const last = events[events.length - 1] as JournalEvent;
  const retired = sealEvent(
    last,
    makeEvent('till.retired', { lastInvoiceDocumentNo: '0000000003' }, env()),
  );
  return { before: events, after: [...events, retired], retired };
};

describe('till.retired event', () => {
  it('is a known event type, terminal, and passes validateEvent', () => {
    expect(EVENT_TYPES).toContain('till.retired');
    expect(TERMINAL_EVENT_TYPE).toBe('till.retired');
    const { retired, before } = withRetired();
    expect(isTerminalEvent(retired)).toBe(true);
    expect(isTerminalEvent(before[0] as JournalEvent)).toBe(false);
    expect(validateEvent(retired).ok).toBe(true);
  });

  it('accepts a null last invoice number', () => {
    const { events, env } = fixtureDay();
    const e = sealEvent(
      events[events.length - 1] as JournalEvent,
      makeEvent('till.retired', { lastInvoiceDocumentNo: null }, env()),
    );
    expect(renderJournalText([...events, e])).toContain('TILL RETIRED LAST SI NONE');
  });

  it('EJ text names the last invoice and the chain stays OK', () => {
    const lines = renderJournalText(withRetired().after);
    expect(lines).toContain('TILL RETIRED LAST SI 0000000003');
    expect(lines[lines.length - 1]).toBe('CHAIN OK');
  });

  it('prints nothing: printDocFor says NOT_PRINTABLE', () => {
    const { retired } = withRetired();
    const ctx = { master: sampleMaster(), invoiceById: () => undefined };
    try {
      printDocFor(retired, ctx, { reprint: false });
      throw new Error('should throw');
    } catch (err) {
      expect((err as CoreError).code).toBe('NOT_PRINTABLE');
    }
  });
});

describe('terminal rule', () => {
  it('fold marks retired and records the terminal seq', () => {
    const { before, after, retired } = withRetired();
    const s0 = foldTillState(before);
    expect(s0.retired).toBe(false);
    expect(s0.retiredSeq).toBeNull();
    const s1 = foldTillState(after);
    expect(s1.retired).toBe(true);
    expect(s1.retiredSeq).toBe(retired.seq);
    expect(s1.lastSeq).toBe(retired.seq);
  });

  it('applyEvent refuses any event after till.retired with TILL_RETIRED', () => {
    const { after, retired } = withRetired();
    const state = foldTillState(after);
    const { env } = fixtureDay();
    const next = sealEvent(retired, makeEvent('drawer.opened', { reason: 'no-sale' }, env()));
    try {
      applyEvent(state, next);
      throw new Error('should throw');
    } catch (err) {
      expect((err as CoreError).code).toBe('TILL_RETIRED');
    }
    const again = sealEvent(
      retired,
      makeEvent('till.retired', { lastInvoiceDocumentNo: null }, env()),
    );
    expect(() => applyEvent(state, again)).toThrowError(/sealed/);
  });

  it('verifyChain refuses an otherwise valid event after till.retired', () => {
    const { after, retired } = withRetired();
    const { env } = fixtureDay();
    expect(verifyChain(after)).toEqual({ ok: true });
    const extra = sealEvent(retired, makeEvent('drawer.opened', { reason: 'no-sale' }, env()));
    expect(verifyChain([...after, extra])).toEqual({
      ok: false,
      index: after.length,
      reason: 'retired',
    });
  });

  it('a training-flagged till.retired is refused by the fold', () => {
    const { before } = withRetired();
    const state = foldTillState(before);
    const training = sealEvent(
      before[before.length - 1] as JournalEvent,
      makeEvent('till.retired', { lastInvoiceDocumentNo: null }, fixtureDay().env(true)),
    );
    expect(() => applyEvent(state, training)).toThrowError(CoreError);
  });
});

describe('readings are unaffected by till.retired', () => {
  it('X reading totals are identical with and without it', () => {
    const { before, after } = withRetired();
    const a = computeXReading(before, { readingNo: 1, to: TO });
    const b = computeXReading(after, { readingNo: 1, to: TO });
    expect(b.totals).toEqual(a.totals);
    expect(b.from).toBe(a.from);
  });

  it('fold keeps grand total, counters and serials', () => {
    const { before, after } = withRetired();
    const a = foldTillState(before);
    const b = foldTillState(after);
    expect(b.grandTotal).toBe(a.grandTotal);
    expect(b.zCounter).toBe(a.zCounter);
    expect(b.xCounter).toBe(a.xCounter);
    expect(b.nextSerial).toEqual(a.nextSerial);
    expect(b.openBusinessDate).toBe(a.openBusinessDate);
  });
});
