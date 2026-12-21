import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { makeEvent } from '@pos-base/core';
import type { Invoice, JournalEvent } from '@pos-base/core';
import { KNOWN_EVENT, sealAll } from '@pos-base/core/testing';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import type { Db } from '../src/db/open.js';
import { migrate } from '../src/db/migrate.js';

export interface ChainOpts {
  training?: boolean | ((seq: number) => boolean);
  storeId?: string;
  businessId?: string;
  /** ISO timestamp with offset for seq 1; each later event is one minute after. */
  startAt?: string;
}

export const authFor = (
  tillId: string,
  storeId = 'store-1',
  businessId = 'biz-1',
): { tillId: string; storeId: string; businessId: string } => ({ tillId, storeId, businessId });

const baseInvoice = (): Invoice => {
  if (KNOWN_EVENT.type !== 'sale.completed') throw new Error('KNOWN_EVENT must be a sale');
  return KNOWN_EVENT.payload.invoice;
};

/** n sealed events (seq 1..n, valid chain) for a till; sale.completed with unique invoice ids. */
export const chainFor = (tillId: string, n: number, opts: ChainOpts = {}): JournalEvent[] => {
  const storeId = opts.storeId ?? 'store-1';
  const businessId = opts.businessId ?? 'biz-1';
  const start = Date.parse(opts.startAt ?? '2026-12-05T09:00:00.000+08:00');
  const unsealed = [];
  for (let seq = 1; seq <= n; seq++) {
    const training =
      typeof opts.training === 'function' ? opts.training(seq) : (opts.training ?? false);
    const at = new Date(start + (seq - 1) * 60_000 + 8 * 3_600_000);
    const iso = at.toISOString().replace('Z', '') + '+08:00';
    const invoice = structuredClone(baseInvoice());
    invoice.id = `${tillId}-inv-${seq}` as Invoice['id'];
    invoice.documentNo = training
      ? `T-${String(seq).padStart(6, '0')}`
      : String(seq).padStart(10, '0');
    invoice.tillId = tillId as Invoice['tillId'];
    invoice.storeId = storeId as Invoice['storeId'];
    invoice.businessId = businessId as Invoice['businessId'];
    unsealed.push(
      makeEvent(
        'sale.completed',
        { invoice },
        {
          eventId: crypto.randomUUID() as JournalEvent['eventId'],
          businessId: businessId as JournalEvent['businessId'],
          storeId: storeId as JournalEvent['storeId'],
          tillId: tillId as JournalEvent['tillId'],
          occurredAt: iso as JournalEvent['occurredAt'],
          businessDate: iso.slice(0, 10) as JournalEvent['businessDate'],
          actorId: KNOWN_EVENT.actorId,
          training,
        },
      ),
    );
  }
  return sealAll(unsealed);
};

export interface FreshDb {
  db: Db;
  dir: string;
  cleanup: () => void;
}

/** Temp-file SQLite database, migrated. Call cleanup() when done. */
export const freshDb = (): FreshDb => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  const db = openDb(path.join(dir, 'hub.sqlite'));
  migrate(db, MIGRATIONS_DIR);
  return {
    db,
    dir,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};
