import type { SupabaseClient } from '../../lib/supabase';
import { renderJournalText, type JournalEvent } from '@pos-base/core';

/** A journal_events row as the cloud stores it. */
export interface JournalRow {
  event_id: string;
  business_id: string;
  store_id: string;
  till_id: string;
  seq: number;
  type: string;
  schema_version: number;
  occurred_at_raw: string;
  business_date: string;
  actor_id: string;
  training: boolean;
  payload: unknown;
  prev_hash: string;
  hash: string;
  [extra: string]: unknown;
}

/**
 * Rebuilds the exact core envelope (no extra keys, original offset timestamp), so the
 * stored hash still verifies.
 */
export function toJournalEvent(row: JournalRow): JournalEvent {
  return {
    eventId: row.event_id,
    businessId: row.business_id,
    storeId: row.store_id,
    tillId: row.till_id,
    seq: Number(row.seq),
    type: row.type,
    schemaVersion: row.schema_version,
    occurredAt: row.occurred_at_raw,
    businessDate: row.business_date,
    actorId: row.actor_id,
    training: row.training,
    payload: row.payload,
    prevHash: row.prev_hash,
    hash: row.hash,
  } as unknown as JournalEvent;
}

const CSV_HEADER = [
  'seq',
  'event_id',
  'type',
  'occurred_at',
  'business_date',
  'training',
  'document_no',
  'actor_id',
  'prev_hash',
  'hash',
];

/** Document number as the database derives it: the invoice's for a sale, else the slip's. */
function documentNo(e: JournalEvent): string {
  const p = e.payload as unknown as {
    invoice?: { documentNo?: string };
    slipDocumentNo?: string;
  };
  const v = e.type === 'sale.completed' ? p.invoice?.documentNo : p.slipDocumentNo;
  return v ?? '';
}

function quote(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** RFC 4180 CSV (CRLF), a header row then one row per event in seq order. */
export function journalCsv(events: readonly JournalEvent[]): string {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const lines = [CSV_HEADER.join(',')];
  for (const e of sorted) {
    lines.push(
      [
        String(e.seq),
        e.eventId,
        e.type,
        e.occurredAt,
        e.businessDate,
        e.training ? 'true' : 'false',
        documentNo(e),
        e.actorId,
        e.prevHash,
        e.hash,
      ]
        .map(quote)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Electronic journal text, ending CHAIN OK or CHAIN BROKEN AT <seq>. A date-range slice
 * starts mid-chain; core verifyChain only checks the first event's prevHash when seq = 1,
 * so a suffix of a valid chain verifies and a gap or edit inside it does not.
 */
export function journalText(events: readonly JournalEvent[]): string {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  return `${renderJournalText(sorted).join('\n')}\n`;
}

const PAGE = 1000;

/** One till's journal for a business-date range, in seq order, fetched 1000 rows at a time. */
export async function fetchJournalEvents(
  supabase: SupabaseClient,
  tillId: string,
  from: string,
  to: string,
): Promise<JournalEvent[]> {
  const out: JournalEvent[] = [];
  for (let start = 0; ; start += PAGE) {
    const res = await supabase
      .from('journal_events')
      .select(
        'event_id, business_id, store_id, till_id, seq, type, schema_version, occurred_at_raw, business_date, actor_id, training, payload, prev_hash, hash',
      )
      .eq('till_id', tillId)
      .gte('business_date', from)
      .lte('business_date', to)
      .order('seq', { ascending: true })
      .range(start, start + PAGE - 1);
    if (res.error) throw new Error(res.error.message);
    const rows = (res.data ?? []) as unknown as JournalRow[];
    out.push(...rows.map(toJournalEvent));
    if (rows.length < PAGE) return out;
  }
}

/** Saves text as a file in the browser. */
export function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
