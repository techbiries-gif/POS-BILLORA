import { GENESIS_HASH, canonicalJson, validateEvent } from '@pos-base/core';
import type { JournalEvent } from '@pos-base/core';
import type { Db } from '../db/open.js';
import { refreshGaps, tillCursor } from './cursor.js';
import type { TillCursor } from './cursor.js';

export { tillCursor } from './cursor.js';

export type IngestError =
  'event_conflict' | 'seq_conflict' | 'invalid_event' | 'wrong_till' | 'till_retired';

export type IngestOutcome =
  | {
      ok: true;
      results: Array<{ eventId: string; status: 'stored' | 'duplicate' }>;
      cursor: TillCursor;
    }
  | {
      ok: false;
      error: IngestError;
      eventId: string;
      issues?: string[];
      /** `till_retired` only: the stored `till.retired` event (seq and hash), when the hub holds one. */
      head?: { seq: number; hash: string };
    };

export interface IngestAuth {
  tillId: string;
  storeId: string;
  businessId: string;
}

export interface IngestOpts {
  source?: 'till' | 'restore';
  onStored?: (count: number) => void;
}

type Failure = Extract<IngestOutcome, { ok: false }>;

class Reject extends Error {
  constructor(
    readonly failure: Failure,
    readonly alert?: { kind: string; detail: object },
  ) {
    super(failure.error);
  }
}

const idOf = (x: unknown): string => {
  if (typeof x === 'object' && x !== null) {
    const id = (x as { eventId?: unknown }).eventId;
    if (typeof id === 'string') return id;
  }
  return '';
};

const INSERT = `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
  occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
  VALUES (@event_id, @business_id, @store_id, @till_id, @seq, @type, @business_date,
  @occurred_at, @actor_id, @training, @schema_version, @prev_hash, @hash, @body, @received_at, @source)`;

export const ingestEvents = (
  db: Db,
  auth: IngestAuth,
  events: unknown[],
  now: () => Date,
  opts: IngestOpts = {},
): IngestOutcome => {
  const source = opts.source ?? 'till';
  const fail = (error: IngestError, eventId: string, issues?: string[]): IngestOutcome => ({
    ok: false,
    error,
    eventId,
    ...(issues ? { issues } : {}),
  });

  // Phase 1: shape, recomputed hash (core validateEvent) and ownership. No DB access.
  const valid: JournalEvent[] = [];
  for (const raw of events) {
    const v = validateEvent(raw);
    if (!v.ok) return fail('invalid_event', idOf(raw), v.issues);
    const e = v.event;
    if (
      e.tillId !== auth.tillId ||
      e.storeId !== auth.storeId ||
      e.businessId !== auth.businessId
    ) {
      return fail('wrong_till', e.eventId);
    }
    valid.push(e);
  }

  const byEventId = db.prepare('SELECT hash FROM events WHERE event_id = ?');
  const bySeq = db.prepare('SELECT event_id FROM events WHERE till_id = ? AND seq = ?');
  const neighbour = db.prepare('SELECT hash, prev_hash FROM events WHERE till_id = ? AND seq = ?');
  const retiredAt = db.prepare(
    "SELECT MIN(seq) AS s FROM events WHERE till_id = ? AND type = 'till.retired'",
  );
  const insert = db.prepare(INSERT);
  const receivedAt = now().toISOString();

  const run = db.transaction((): IngestOutcome => {
    const status: Array<'stored' | 'duplicate'> = valid.map(() => 'duplicate');
    const order = valid.map((e, i) => ({ e, i })).sort((a, b) => a.e.seq - b.e.seq || a.i - b.i);
    let stored = 0;
    // Nothing may follow a till's terminal `till.retired`: refuse any seq beyond one already stored
    // (or stored earlier in this same batch). The hub does NOT refuse a chained event just because the
    // till is `retiring`: a sale made offline before the till learned it is retiring is a sealed,
    // chained invoice and must still be stored (refusing it would break the chain and lose the invoice).
    // The till itself enforces "no new sales"; the hub only enforces the seal.
    let retiredSeq = (retiredAt.get(auth.tillId) as { s: number | null }).s;
    for (const { e, i } of order) {
      const existing = byEventId.get(e.eventId) as { hash: string } | undefined;
      if (existing) {
        if (existing.hash === e.hash) continue;
        throw new Reject(
          { ok: false, error: 'event_conflict', eventId: e.eventId },
          { kind: 'event_conflict', detail: { tillId: e.tillId, eventId: e.eventId, seq: e.seq } },
        );
      }
      if (retiredSeq !== null && e.seq > retiredSeq) {
        throw new Reject(
          { ok: false, error: 'till_retired', eventId: e.eventId },
          { kind: 'till_retired', detail: { tillId: e.tillId, eventId: e.eventId, seq: e.seq } },
        );
      }
      if (bySeq.get(e.tillId, e.seq)) {
        throw new Reject(
          { ok: false, error: 'seq_conflict', eventId: e.eventId },
          { kind: 'seq_conflict', detail: { tillId: e.tillId, eventId: e.eventId, seq: e.seq } },
        );
      }
      const chain = (why: string): Reject =>
        new Reject({
          ok: false,
          error: 'invalid_event',
          eventId: e.eventId,
          issues: [`chain_break: ${why}`],
        });
      if (e.seq === 1) {
        if (e.prevHash !== GENESIS_HASH) throw chain('seq 1 prevHash is not genesis');
      } else {
        const prev = neighbour.get(e.tillId, e.seq - 1) as { hash: string } | undefined;
        if (prev && prev.hash !== e.prevHash) {
          throw chain(`prevHash does not match seq ${e.seq - 1}`);
        }
      }
      const next = neighbour.get(e.tillId, e.seq + 1) as { prev_hash: string } | undefined;
      if (next && next.prev_hash !== e.hash) {
        throw chain(`seq ${e.seq + 1} prevHash does not match this event`);
      }

      insert.run({
        event_id: e.eventId,
        business_id: e.businessId,
        store_id: e.storeId,
        till_id: e.tillId,
        seq: e.seq,
        type: e.type,
        business_date: e.businessDate,
        occurred_at: e.occurredAt,
        actor_id: e.actorId,
        training: e.training ? 1 : 0,
        schema_version: e.schemaVersion,
        prev_hash: e.prevHash,
        hash: e.hash,
        body: canonicalJson(e),
        received_at: receivedAt,
        source,
      });
      status[i] = 'stored';
      stored++;
      if (e.type === 'till.retired' && (retiredSeq === null || e.seq < retiredSeq)) {
        retiredSeq = e.seq;
      }
    }
    if (stored > 0) refreshGaps(db, auth.tillId, now);
    return {
      ok: true,
      results: valid.map((e, i) => ({ eventId: e.eventId, status: status[i] ?? 'duplicate' })),
      cursor: tillCursor(db, auth.tillId),
    };
  });

  let outcome: IngestOutcome;
  try {
    outcome = run();
  } catch (err) {
    if (!(err instanceof Reject)) throw err;
    // The batch rolled back; the alert is written afterwards so it survives.
    if (err.alert) {
      db.prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?, ?, ?)').run(
        err.alert.kind,
        JSON.stringify(err.alert.detail),
        now().toISOString(),
      );
    }
    if (!err.failure.ok && err.failure.error === 'till_retired') {
      // Read after the rollback, so only a `till.retired` the hub really holds is named.
      const row = db
        .prepare(
          "SELECT seq, hash FROM events WHERE till_id = ? AND type = 'till.retired' ORDER BY seq LIMIT 1",
        )
        .get(auth.tillId) as { seq: number; hash: string } | undefined;
      if (row) return { ...err.failure, head: { seq: row.seq, hash: row.hash } };
    }
    return err.failure;
  }
  if (outcome.ok) {
    const storedCount = outcome.results.filter((r) => r.status === 'stored').length;
    if (storedCount > 0) opts.onStored?.(storedCount);
  }
  return outcome;
};
