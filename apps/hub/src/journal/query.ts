import type { JournalEvent } from '@pos-base/core';
import type { Db } from '../db/open.js';

const parse = (rows: Array<{ body: string }>): JournalEvent[] =>
  rows.map((r) => JSON.parse(r.body) as JournalEvent);

/** One till's events with seq > afterSeq, in seq order. */
export const eventsForTill = (
  db: Db,
  tillId: string,
  afterSeq: number,
  limit: number,
): JournalEvent[] =>
  parse(
    db
      .prepare('SELECT body FROM events WHERE till_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(tillId, afterSeq, limit) as Array<{ body: string }>,
  );

export interface EventsByTillOpts {
  businessDate?: string;
  types?: string[];
  includeTraining?: boolean;
}

/** All of one till's events in seq order, optionally filtered. */
export const eventsByTill = (
  db: Db,
  tillId: string,
  opts: EventsByTillOpts = {},
): JournalEvent[] => {
  const where = ['till_id = ?'];
  const args: Array<string | number> = [tillId];
  if (opts.businessDate !== undefined) {
    where.push('business_date = ?');
    args.push(opts.businessDate);
  }
  if (opts.types && opts.types.length > 0) {
    where.push(`type IN (${opts.types.map(() => '?').join(',')})`);
    args.push(...opts.types);
  }
  if (opts.includeTraining === false) where.push('training = 0');
  return parse(
    db
      .prepare(`SELECT body FROM events WHERE ${where.join(' AND ')} ORDER BY seq`)
      .all(...args) as Array<{ body: string }>,
  );
};

/** True when this till has any event with seq > afterSeq. */
export const hasEventsAfter = (db: Db, tillId: string, afterSeq: number): boolean =>
  db.prepare('SELECT 1 FROM events WHERE till_id = ? AND seq > ? LIMIT 1').get(tillId, afterSeq) !==
  undefined;

/**
 * The sale.completed event for `documentNo` on `tillId` plus every invoice.voided / refund.issued
 * (on any till of the store) that references its invoice id. Uses events_sale_docno_idx.
 */
export const findInvoice = (
  db: Db,
  tillId: string,
  documentNo: string,
): { sale: JournalEvent; adjustments: JournalEvent[] } | undefined => {
  const row = db
    .prepare(
      `SELECT body FROM events
        WHERE type = 'sale.completed' AND till_id = ?
          AND json_extract(body, '$.payload.invoice.documentNo') = ?
        ORDER BY seq LIMIT 1`,
    )
    .get(tillId, documentNo) as { body: string } | undefined;
  if (!row) return undefined;
  const sale = JSON.parse(row.body) as JournalEvent;
  if (sale.type !== 'sale.completed') return undefined;
  const invoiceId = sale.payload.invoice.id;
  const adj = db
    .prepare(
      `SELECT body FROM events
        WHERE (type = 'invoice.voided' AND json_extract(body, '$.payload.invoiceId') = @id)
           OR (type = 'refund.issued' AND json_extract(body, '$.payload.originalInvoiceId') = @id)
        ORDER BY hub_seq`,
    )
    .all({ id: invoiceId }) as Array<{ body: string }>;
  return { sale, adjustments: parse(adj) };
};
