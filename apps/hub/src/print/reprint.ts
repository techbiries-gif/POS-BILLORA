import { printDocFor } from '@pos-base/core';
import type { Invoice, JournalEvent, MasterDataSnapshot, PrintDoc } from '@pos-base/core';
import type { Db } from '../db/open.js';
import { SourceNotSyncedError } from './queue.js';

/**
 * Rebuilds a document from the hub journal for a reprint (never resends original bytes).
 * `getMaster` supplies the till's master snapshot (kept as a parameter to stay decoupled).
 */
export const makeReprintDoc =
  (db: Db, getMaster: (tillId: string) => MasterDataSnapshot | undefined) =>
  (sourceEventId: string): PrintDoc => {
    const row = db.prepare('SELECT body FROM events WHERE event_id = ?').get(sourceEventId) as
      { body: string } | undefined;
    if (!row) throw new SourceNotSyncedError(sourceEventId);
    const event = JSON.parse(row.body) as JournalEvent;
    const master = getMaster(event.tillId);
    if (!master) throw new Error(`no master data for till ${event.tillId}`);
    const invoiceById = (id: string): Invoice | undefined => {
      const rows = db
        .prepare("SELECT body FROM events WHERE till_id = ? AND type = 'sale.completed'")
        .all(event.tillId) as { body: string }[];
      for (const r of rows) {
        const e = JSON.parse(r.body) as JournalEvent;
        if (e.type === 'sale.completed' && e.payload.invoice.id === id) return e.payload.invoice;
      }
      return undefined;
    };
    return printDocFor(event, { master, invoiceById }, { reprint: true });
  };
