import type { JournalEvent } from '@pos-base/core';
import type { Db } from '../db/open.js';
import type { CloudClient } from '../cloud/client.js';
import { ingestEvents } from '../journal/ingest.js';
import { tillCursor } from '../journal/cursor.js';
import { latestStoreMaster, saveStoreMaster } from '../master/store.js';

export class RestoreIntegrityError extends Error {
  constructor(
    message: string,
    readonly detail: { tillId?: string; eventId?: string; issues?: string[] } = {},
  ) {
    super(`restore integrity error: ${message}`);
    this.name = 'RestoreIntegrityError';
  }
}

export class RestoreNotEmptyError extends Error {
  constructor() {
    super('events table is not empty; restore only runs onto an empty database');
    this.name = 'RestoreNotEmptyError';
  }
}

export interface RestoreOptions {
  pageSize?: number;
  /** When given, every restored event must belong to this store / business. */
  storeId?: string;
  businessId?: string;
  now?: () => Date;
}

export interface RestoreResult {
  events: number;
  tills: number;
  /** 'failed': journal restored, master pull failed; sync-down will retry. */
  master: 'saved' | 'unchanged' | 'failed';
}

const countEvents = (db: Db): number =>
  (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;

export const isJournalEmpty = (db: Db): boolean =>
  db.prepare('SELECT 1 FROM events LIMIT 1').get() === undefined;

const verifyTills = (db: Db, tills: Set<string>): void => {
  for (const tillId of tills) {
    const max = (
      db.prepare('SELECT MAX(seq) AS m FROM events WHERE till_id = ?').get(tillId) as { m: number }
    ).m;
    const c = tillCursor(db, tillId);
    if (c.missing.length > 0 || c.hubContiguousSeq !== max) {
      throw new RestoreIntegrityError(
        `till ${tillId} is not contiguous from seq 1 (contiguous to ${c.hubContiguousSeq}, max ${max})`,
        { tillId, issues: c.missing.slice(0, 10).map((s) => `missing seq ${s}`) },
      );
    }
  }
};

/**
 * Rebuilds the journal on an empty hub from the cloud copy. One BEGIN IMMEDIATE spans the async
 * paging loop; ingestEvents' own transactions become savepoints. Any problem rolls back to empty.
 */
export const restoreFromCloud = async (
  db: Db,
  cloud: CloudClient,
  opts: RestoreOptions = {},
): Promise<RestoreResult> => {
  const pageSize = opts.pageSize ?? 1000;
  const now = opts.now ?? ((): Date => new Date());
  if (db.inTransaction) throw new Error('restore must not run inside a transaction');

  db.exec('BEGIN IMMEDIATE');
  const tills = new Set<string>();
  let total = 0;
  try {
    if (!isJournalEmpty(db)) throw new RestoreNotEmptyError();
    const ackedAt = now().toISOString();
    const ack = db.prepare(
      'INSERT INTO event_cloud_ack (hub_seq, acked_at) SELECT hub_seq, ? FROM events WHERE hub_seq > ?',
    );
    const maxHubSeq = db.prepare('SELECT COALESCE(MAX(hub_seq), 0) AS m FROM events');

    let after = 0;
    for (;;) {
      const page = await cloud.fetchEvents(after, pageSize);
      const before = (maxHubSeq.get() as { m: number }).m;
      const byTill = new Map<string, JournalEvent[]>();
      for (const e of page.events) {
        if (typeof e?.tillId !== 'string') {
          throw new RestoreIntegrityError('cloud event without a tillId', {
            eventId: String((e as { eventId?: unknown } | undefined)?.eventId ?? ''),
          });
        }
        if (
          (opts.storeId !== undefined && e.storeId !== opts.storeId) ||
          (opts.businessId !== undefined && e.businessId !== opts.businessId)
        ) {
          throw new RestoreIntegrityError(`event ${e.eventId} belongs to another store/business`, {
            tillId: e.tillId,
            eventId: e.eventId,
          });
        }
        const list = byTill.get(e.tillId) ?? [];
        list.push(e);
        byTill.set(e.tillId, list);
      }
      for (const [tillId, evs] of byTill) {
        const first = evs[0] as JournalEvent;
        const r = ingestEvents(
          db,
          { tillId, storeId: first.storeId, businessId: first.businessId },
          evs,
          now,
          { source: 'restore' },
        );
        if (!r.ok) {
          throw new RestoreIntegrityError(`till ${tillId}: ${r.error} at event ${r.eventId}`, {
            tillId,
            eventId: r.eventId,
            ...(r.issues ? { issues: r.issues } : {}),
          });
        }
        tills.add(tillId);
        total += r.results.filter((x) => x.status === 'stored').length;
      }
      ack.run(ackedAt, before);
      if (page.next === null) break;
      if (page.next <= after)
        throw new RestoreIntegrityError('cloud paging cursor did not advance');
      after = page.next;
    }
    if (total !== countEvents(db)) throw new RestoreIntegrityError('restored count mismatch');
    verifyTills(db, tills);
    db.exec('COMMIT');
  } catch (e) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw e;
  }

  let master: RestoreResult['master'] = 'failed';
  try {
    const known = latestStoreMaster(db)?.version ?? 0;
    const res = await cloud.pullMaster(known);
    if (!('unchanged' in res)) {
      const saved = saveStoreMaster(db, res, now());
      master = saved.ok && saved.applied ? 'saved' : saved.ok ? 'unchanged' : 'failed';
    } else {
      master = 'unchanged';
    }
  } catch {
    master = 'failed';
  }
  return { events: total, tills: tills.size, master };
};
