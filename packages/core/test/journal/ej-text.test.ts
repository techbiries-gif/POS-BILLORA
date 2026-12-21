import { describe, it, expect } from 'vitest';
import { computeXReading, computeZReading, makeEvent, type JournalEvent } from '../../src/index.js';
import { sealEvent } from '../../src/journal/chain.js';
import { renderJournalText } from '../../src/journal/ej-text.js';
import { fixtureDay } from '../fixtures/fixture-day.js';

const { events, env } = fixtureDay();

describe('renderJournalText', () => {
  it('empty journal is CHAIN OK', () => {
    expect(renderJournalText([])).toEqual(['CHAIN OK']);
  });

  it('lists every fixture event in seq order and ends CHAIN OK', () => {
    const lines = renderJournalText(events);
    const headers = lines.filter((l) => l.startsWith('#'));
    expect(headers.map((l) => l.split(' ')[0])).toEqual(events.map((e) => `#${String(e.seq)}`));
    expect(lines[lines.length - 1]).toBe('CHAIN OK');
  });

  it('marks training events and uses T- numbers', () => {
    const lines = renderJournalText(events);
    expect(lines.filter((l) => l.endsWith(' TRAINING')).length).toBe(4);
    expect(lines.some((l) => l.startsWith('SI T-000001 TOTAL '))).toBe(true);
  });

  it('marks a cashier-confirmed drawer open and leaves printer-proven ones plain', () => {
    const mk = (payload: { reason: 'sale'; evidence?: 'cashier' | 'printer' }): string[] =>
      renderJournalText([sealEvent(null, makeEvent('drawer.opened', payload, env()))]);
    expect(mk({ reason: 'sale', evidence: 'cashier' })).toContain('DRAWER sale (cashier)');
    expect(mk({ reason: 'sale', evidence: 'printer' })).toContain('DRAWER sale');
    expect(mk({ reason: 'sale' })).toContain('DRAWER sale');
  });

  it('tampered seq 3 ends CHAIN BROKEN AT 3', () => {
    const bad = structuredClone(events);
    const e = bad[2] as JournalEvent;
    if (e.type !== 'sale.completed') throw new Error('fixture');
    e.payload.invoice.totals.totalDue = (e.payload.invoice.totals.totalDue + 1) as never;
    const lines = renderJournalText(bad);
    expect(lines[lines.length - 1]).toBe('CHAIN BROKEN AT 3');
  });

  it('fixture day snapshot', () => {
    expect(renderJournalText(events).join('\n')).toMatchSnapshot();
  });

  it('prints reading lines for X and Z', () => {
    const to = '2026-12-05T23:00:00.000+08:00';
    const xr = computeXReading(events, { readingNo: 1, to });
    const x = sealEvent(events[events.length - 1] as JournalEvent, {
      ...makeEvent('reading.x', { reading: xr }, env()),
    });
    const zr = computeZReading([...events, x], { businessDate: '2026-12-05', to });
    const z = sealEvent(x, { ...makeEvent('reading.z', { reading: zr }, env()) });
    const text = renderJournalText([...events, x, z]).join('\n');
    expect(text).toContain('X READING NO 1 GROSS 1,870.00 NET 1,319.27');
    expect(text).toContain('Z READING COUNTER 1 GROSS 1,870.00 NET 1,319.27');
    expect(text).toContain('OLD GT 0.00 NEW GT 1,870.00');
  });
});
