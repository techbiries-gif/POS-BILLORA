import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KNOWN_EVENT, sealAll } from '@pos-base/core/testing';
import type { JournalEvent, UnsealedEvent } from '@pos-base/core';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake } from '../menu/menuTestkit';
import { TodayProvider, defaultRange, manilaToday } from './salesData';
import { journalCsv, journalText, toJournalEvent } from './exportJournal';
import { pesos } from '../../lib/format';

const STORES = [
  { id: 's1', business_id: 'b1', name: 'Makati', active: true },
  { id: 's2', business_id: 'b1', name: 'Cebu', active: true },
];
const TILLS = [
  { id: 't1', business_id: 'b1', store_id: 's1', name: 'Till 1', min: '123' },
  { id: 't2', business_id: 'b1', store_id: 's1', name: 'Till 2', min: '124' },
];
const DAY = {
  store_id: 's1',
  business_id: 'b1',
  business_date: '2026-12-06',
  gross_sales: 125000,
  sc_pwd_vat_removed: 0,
  sc_discount: 500,
  pwd_discount: 300,
  service_charge: 1000,
  service_charge_vat: 0,
  void_amount: 2000,
  refund_amount: 1500,
  net_sales: '110000',
  vatable_sales: 100000,
  vat_amount: 12000,
  vat_exempt_sales: 5000,
  zero_rated_sales: 700,
  till_count: 2,
  z_count: 1,
  continuity_warnings: 1,
  training_event_count: 3,
};
const OK_DAY = {
  ...DAY,
  business_date: '2026-12-05',
  gross_sales: 50000,
  till_count: 1,
  z_count: 1,
  continuity_warnings: 0,
  training_event_count: 0,
};
const OLD_DAY = { ...OK_DAY, business_date: '2026-10-01' };

function renderAt(route: string, tables: Record<string, Record<string, unknown>[]>) {
  const fake = menuFake({ stores: STORES, tills: TILLS, ...tables });
  renderApp(
    <TodayProvider value="2026-12-07">
      <App />
    </TodayProvider>,
    fake.client,
    route,
  );
  return fake;
}

function blobText(b: Blob | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!b) return reject(new Error('no blob'));
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read failed'));
    r.readAsText(b);
  });
}

function stripSeal(e: JournalEvent): UnsealedEvent {
  const rest: Record<string, unknown> = { ...e };
  delete rest['seq'];
  delete rest['prevHash'];
  delete rest['hash'];
  return rest as unknown as UnsealedEvent;
}

describe('dates', () => {
  it('computes Manila today and a 14-day range ending today', () => {
    expect(manilaToday(new Date('2026-12-06T17:00:00Z'))).toBe('2026-12-07');
    expect(defaultRange('2026-12-07')).toEqual({ from: '2026-11-24', to: '2026-12-07' });
  });
});

describe('format', () => {
  it('renders pesos with the peso sign', () => {
    expect(pesos(125000)).toBe('₱1,250.00');
  });
});

describe('DailySales', () => {
  it('shows amounts, missing Z warning, training count and GT continuity', async () => {
    renderAt('/sales', { daily_sales: [DAY, OK_DAY, OLD_DAY] });
    const row = (await screen.findByText('2026-12-06')).closest('tr') as HTMLElement;
    expect(within(row).getByText('₱1,250.00')).toBeInTheDocument();
    expect(within(row).getByText('₱1,100.00')).toBeInTheDocument(); // net arrived as a string
    expect(within(row).getByText('Z reading missing for 1 till')).toBeInTheDocument();
    expect(within(row).getByText('3 training events')).toBeInTheDocument();
    expect(within(row).getByText('GT continuity')).toBeInTheDocument();
    const ok = screen.getByText('2026-12-05').closest('tr') as HTMLElement;
    expect(within(ok).queryByText(/Z reading missing/)).toBeNull();
    expect(within(ok).queryByText('GT continuity')).toBeNull();
    // outside the default 14-day window
    expect(screen.queryByText('2026-10-01')).toBeNull();
  });

  it('pluralises tills and never adds training events to the totals', async () => {
    renderAt('/sales', {
      daily_sales: [{ ...DAY, till_count: 3, z_count: 1, training_event_count: 1 }],
    });
    expect(await screen.findByText('Z reading missing for 2 tills')).toBeInTheDocument();
    expect(screen.getByText('1 training event')).toBeInTheDocument();
    expect(screen.getByText('₱1,250.00')).toBeInTheDocument();
  });

  it('filters by store', async () => {
    renderAt('/sales', {
      daily_sales: [DAY, { ...OK_DAY, store_id: 's2', gross_sales: 99900 }],
    });
    await screen.findByText('₱1,250.00');
    await userEvent.selectOptions(screen.getByLabelText('Store'), 's2');
    await waitFor(() => expect(screen.queryByText('₱1,250.00')).toBeNull());
    expect(screen.getByText('₱999.00')).toBeInTheDocument();
  });
});

const Z1 = {
  event_id: 'e9',
  business_id: 'b1',
  store_id: 's1',
  till_id: 't1',
  business_date: '2026-12-06',
  z_counter: 4,
  gt_reset_counter: 0,
  first_invoice: '000010',
  last_invoice: '000025',
  net_sales: 110000,
  old_grand_total: 500000,
  new_grand_total: '625000',
  continuity_ok: false,
};

describe('ZHistory', () => {
  it('shows counters, invoice range, GT old to new, continuity and gap warnings', async () => {
    renderAt('/sales/z', {
      z_readings: [Z1],
      journal_gaps: [{ business_id: 'b1', store_id: 's1', till_id: 't1', gap_from: 5, gap_to: 7 }],
    });
    const row = (await screen.findByText('2026-12-06')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Till 1')).toBeInTheDocument();
    expect(within(row).getByText('4')).toBeInTheDocument();
    expect(within(row).getByText('000010 – 000025')).toBeInTheDocument();
    expect(within(row).getByText('₱1,100.00')).toBeInTheDocument();
    expect(within(row).getByText('₱5,000.00 → ₱6,250.00')).toBeInTheDocument();
    expect(within(row).getByText('GT continuity')).toBeInTheDocument();
    expect(await screen.findByText('Till 1: journal missing seq 5–7')).toBeInTheDocument();
  });

  it('downloads the CSV and journal text for a till and date range', async () => {
    const events = sealAll(
      ['ev-1', 'ev-2'].map((eventId) => ({
        ...stripSeal(KNOWN_EVENT),
        eventId,
        storeId: 's1',
        tillId: 't1',
      })),
    );
    const rows = events.map((e, i) => ({
      event_id: e.eventId,
      business_id: e.businessId,
      store_id: 's1',
      till_id: 't1',
      seq: e.seq,
      type: e.type,
      schema_version: 1,
      occurred_at_raw: e.occurredAt,
      business_date: '2026-12-05',
      actor_id: e.actorId,
      training: false,
      payload: e.payload,
      prev_hash: e.prevHash,
      hash: e.hash,
      document_no: `d${String(i)}`,
    }));
    const fake = renderAt('/sales/z', { z_readings: [], journal_events: rows.reverse() });
    const blobs: Blob[] = [];
    const create = vi.fn((b: Blob) => {
      blobs.push(b);
      return 'blob:x';
    });
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await screen.findByRole('option', { name: 'Till 1' });
    await userEvent.selectOptions(screen.getByLabelText('Export till'), 't1');
    await userEvent.click(screen.getByRole('button', { name: 'Download journal (.txt)' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const txt = await blobText(blobs[0]);
    expect(txt.trimEnd().endsWith('CHAIN OK')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    const csv = await blobText(blobs[1]);
    expect(csv.trim().split('\r\n')).toHaveLength(3);
    expect(fake.from).toHaveBeenCalledWith('journal_events');
  });
});

describe('exportJournal', () => {
  const chain = sealAll([
    { ...stripSeal(KNOWN_EVENT), eventId: 'a' },
    { ...stripSeal(KNOWN_EVENT), eventId: 'b', training: true },
    {
      ...stripSeal(KNOWN_EVENT),
      eventId: 'c',
      type: 'drawer.opened',
      payload: { reason: 'no-sale' },
    },
  ] as UnsealedEvent[]);

  it('CSV has a header and one row per event in seq order', () => {
    const csv = journalCsv([
      chain[2] as JournalEvent,
      chain[0] as JournalEvent,
      chain[1] as JournalEvent,
    ]);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'seq,event_id,type,occurred_at,business_date,training,document_no,actor_id,prev_hash,hash',
    );
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).map((l) => l.split(',')[0])).toEqual(['1', '2', '3']);
    expect(lines[1]).toContain('sale.completed');
    expect(lines[1]).toContain(',false,');
    expect(lines[2]).toContain(',true,');
  });

  it('quotes fields containing commas, quotes or newlines', () => {
    const e = { ...(chain[0] as JournalEvent), actorId: 'a,"b"\nc' } as JournalEvent;
    expect(journalCsv([e])).toContain('"a,""b""\nc"');
  });

  it('EJ text of a valid chain ends CHAIN OK, a tampered copy CHAIN BROKEN AT <seq>', () => {
    expect(journalText(chain).trimEnd().split('\n').pop()).toBe('CHAIN OK');
    const bad = [...chain];
    bad[1] = { ...(bad[1] as JournalEvent), actorId: 'tampered' } as JournalEvent;
    expect(journalText(bad).trimEnd().split('\n').pop()).toBe('CHAIN BROKEN AT 2');
  });

  it('a date-range suffix of the chain still verifies', () => {
    expect(journalText(chain.slice(1)).trimEnd().split('\n').pop()).toBe('CHAIN OK');
  });

  it('toJournalEvent maps a DB row to exactly the core keys', () => {
    const e = chain[0] as JournalEvent;
    const row = {
      event_id: e.eventId,
      cloud_seq: 9,
      business_id: e.businessId,
      store_id: e.storeId,
      till_id: e.tillId,
      seq: e.seq,
      type: e.type,
      schema_version: 1,
      occurred_at: '2026-12-05T04:00:00+00:00',
      occurred_at_raw: e.occurredAt,
      business_date: e.businessDate,
      actor_id: e.actorId,
      training: e.training,
      payload: e.payload,
      prev_hash: e.prevHash,
      hash: e.hash,
      document_no: 'x',
    };
    expect(toJournalEvent(row)).toEqual(e);
    expect(Object.keys(toJournalEvent(row)).sort()).toEqual(Object.keys(e).sort());
  });
});
