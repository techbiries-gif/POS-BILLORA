import { describe, it, expect } from 'vitest';
import {
  computeXReading,
  computeZReading,
  makeEvent,
  renderBytes,
  renderText,
  type JournalEvent,
} from '../../src/index.js';
import { sealEvent } from '../../src/journal/chain.js';
import { renderJournalText } from '../../src/journal/ej-text.js';
import { noSaleSlipDoc } from '../../src/receipts/no-sale-slip.js';
import { printDocFor } from '../../src/receipts/print-doc-for.js';
import { sampleMaster, sealAll } from '../../src/testing/index.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const master = sampleMaster();
const { events, env } = fixtureDay();
const ctx = { master, invoiceById: () => undefined };

const noSale = (
  payload: Extract<JournalEvent, { type: 'drawer.opened' }>['payload'],
): Extract<JournalEvent, { type: 'drawer.opened' }> => {
  const e = sealEvent(
    events[events.length - 1] as JournalEvent,
    makeEvent('drawer.opened', payload, { ...env(), occurredAt: '2026-12-05T13:00:09.000Z' }),
  );
  if (e.type !== 'drawer.opened') throw new Error('fixture');
  return e;
};

const change = noSale({
  reason: 'no-sale',
  supervisorId: 'user-2001',
  noSaleReason: 'change',
  slipAt: '2026-12-05T12:59:30.000Z',
});
const other = noSale({
  reason: 'no-sale',
  supervisorId: 'user-2001',
  noSaleReason: 'other',
  note: 'Give tip to rider',
  slipAt: '2026-12-05T12:59:30.000Z',
});

describe('no-sale slip', () => {
  it('prints the business header, till, time, cashier, supervisor, reason and the not-an-OR line', () => {
    const lines = renderText(noSaleSlipDoc(change, master, { reprint: false }), { width: 48 });
    const text = lines.join('\n');
    expect(text).toContain(master.business.registeredName);
    expect(text).toContain(`MIN ${master.till.min}`);
    expect(text).toContain('NO SALE');
    expect(text).toContain(`Till ${master.till.name} (MIN ${master.till.min})`);
    expect(text).toContain('2026-12-05 20:59'); // slipAt, not occurredAt (21:00)
    expect(text).toContain('Cashier: ');
    expect(text).toContain('Supervisor: Ben Santos');
    expect(text).toContain('Reason: Change');
    expect(text).toContain('THIS IS NOT AN OFFICIAL RECEIPT');
    expect(text).not.toMatch(/Slip No|SI No|Invoice/i); // unnumbered, non-fiscal
  });

  it('shows the note for Other', () => {
    const text = renderText(noSaleSlipDoc(other, master, { reprint: false }), {
      width: 42,
    }).join('\n');
    expect(text).toContain('Reason: Other - Give tip to rider');
  });

  it('layout bytes are stable: cut at the end, and a REPRINT banner when reprinted', () => {
    const doc = noSaleSlipDoc(change, master, { reprint: false });
    expect(doc[doc.length - 1]).toEqual({ kind: 'cut' });
    const re = renderText(noSaleSlipDoc(change, master, { reprint: true }), { width: 48 });
    expect(re[0]).toContain('REPRINT');
    expect(renderBytes(doc, { width: 48 }).length).toBeGreaterThan(0);
    expect(renderBytes(doc, { width: 48 })).toEqual(renderBytes(doc, { width: 48 }));
  });

  it('printDocFor renders the slip from the event, and adds exactly one kick only when asked', () => {
    const plain = printDocFor(change, ctx, { reprint: false });
    expect(plain).toEqual(noSaleSlipDoc(change, master, { reprint: false }));
    const kick = printDocFor(change, ctx, { reprint: false, kickDrawer: true });
    expect(kick).toEqual([...plain, { kind: 'drawer' }]);
    expect(kick.filter((b) => b.kind === 'drawer').length).toBe(1);
  });

  it('old no-sale events (no noSaleReason) and other opens stay a bare drawer block', () => {
    const old = events.find((e) => e.type === 'drawer.opened') as JournalEvent;
    expect(printDocFor(old, ctx, { reprint: false, kickDrawer: true })).toEqual([
      { kind: 'drawer' },
    ]);
  });

  it('the slip bytes are identical when rebuilt from a sealed copy of the same payload', () => {
    // What the till prints (a pending event: same payload, same actor) vs core's rendering of the journaled one.
    const pending = {
      ...change,
      seq: 0,
      hash: '',
      prevHash: '',
      occurredAt: change.payload.slipAt,
    };
    const printed = renderBytes(
      printDocFor(pending as JournalEvent, ctx, { reprint: false, kickDrawer: true }),
      { width: 48 },
    );
    const journaled = renderBytes(printDocFor(change, ctx, { reprint: false, kickDrawer: true }), {
      width: 48,
    });
    expect(printed).toEqual(journaled);
  });
});

describe('no-sale in the electronic journal and readings', () => {
  it('EJ text carries the reason, people and the not-an-OR line', () => {
    const lines = renderJournalText([...events, other]);
    expect(lines.some((l) => l.startsWith('#') && l.includes('2026-12-05 21:00:09'))).toBe(true);
    expect(lines).toContain('DRAWER no-sale OTHER');
    expect(lines).toContain('  NO SALE Other - Give tip to rider');
    expect(lines).toContain('  THIS IS NOT AN OFFICIAL RECEIPT');
    expect(lines[lines.length - 1]).toBe('CHAIN OK');
  });

  it('X and Z readings count no-sale opens', () => {
    const evs = sealAll([
      makeEvent('shift.opened', { shiftId: 'sh-9', openingFloat: 0 as never }, env()),
      makeEvent('drawer.opened', change.payload, env()),
      makeEvent('drawer.opened', other.payload, env()),
    ]);
    const x = computeXReading(evs, {
      shiftId: 'sh-9',
      readingNo: 1,
      to: '2026-12-05T23:00:00.000+08:00',
    });
    expect(x.totals.counts.drawerOpens).toBe(2);
    const z = computeZReading(evs, {
      businessDate: '2026-12-05',
      to: '2026-12-05T23:00:00.000+08:00',
    });
    expect(z.totals.counts.drawerOpens).toBe(2);
  });
});
