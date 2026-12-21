/**
 * Outbox forwarder: ships journal events to the hub in seq order and removes an outbox row only when the
 * hub acknowledges its eventId (stored or duplicate). Journal rows are NEVER deleted — the outbox is a
 * to-do list pointing at the journal (the event body is always read from `journal` by seq).
 *
 * Failure handling: network/5xx/etc -> attempts++, lastError set, exponential backoff 1 s -> 60 s (reset on
 * success). While connectivity says 'standalone' no timer runs; the loop waits for connectivity to flip
 * back to 'online' and then drains immediately. 409 (seq/event conflict) and 422 (invalid event) stop the
 * loop and raise a blocking error; the rows are kept. 401 till_revoked / unauthorized and 403 wrong_till set
 * the persisted "needs re-pair" flag and stop the loop (no retry timer); rows are kept and sent after a re-pair.
 */
import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import type { JournalEvent } from '../core';
import type { TillHead } from '../contracts';
import type { OutboxRow, TillDb } from '../db/schema';
import { journal as defaultJournal } from '../db/journal';
import { raiseBlockingError } from '../screens/blockingError';
import { classifyHubError, HubError, hubClient, type HubClient } from './hubClient';
import { flagNeedsRepair, getNeedsRepair, subscribeNeedsRepair } from '../device/repair';
import { connectivity as defaultConnectivity, type Connectivity } from './connectivity';

export const OUTBOX_BATCH = 500;
export const BACKOFF_START_MS = 1_000;
export const BACKOFF_CAP_MS = 60_000;

export type OutboxRunStatus =
  /** nothing attempted: no hub client, standalone, or blocked earlier */
  | 'idle'
  /** everything sent was acknowledged and nothing is left */
  | 'drained'
  /** progress made, more rows remain (batch limit) */
  | 'more'
  /** the hub left some sent events unacknowledged */
  | 'partial'
  /** network / server failure */
  | 'failed'
  /** conflict or invalid event: stopped, needs support */
  | 'blocked'
  /** the hub no longer recognises this till: stopped (rows kept) until it is paired again */
  | 'needs_repair';

export interface OutboxRunResult {
  status: OutboxRunStatus;
  sent: number;
  acked: number;
}

export interface OutboxDeps {
  db: TillDb;
  client: () => HubClient | null;
  connectivity: Pick<Connectivity, 'getSnapshot' | 'onChange'>;
  /** Called after each successful journal append (e.g. `journal().subscribe`). */
  journalSubscribe?: (listener: () => void) => () => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  /** True while the till must be paired again: nothing is sent and no retry timer runs. */
  needsRepair?: () => boolean;
  /** Called when a send is refused as revoked / wrong_till / unauthorized. */
  onNeedsRepair?: () => void;
  /** Subscribe to changes of `needsRepair` (the loop wakes when it clears). */
  needsRepairSubscribe?: (listener: () => void) => () => void;
  /**
   * True once the till's own journal holds `till.retired`. A hub 409 `till_retired` whose head (seq and hash)
   * equals that event then counts as delivered; any other `till_retired` is a blocking error.
   */
  isSealed?: () => boolean;
}

export interface Outbox {
  /** Start the loop; returns stop(). */
  start(): () => void;
  /** Run a cycle as soon as possible. */
  wake(): void;
  /** One send attempt (used by the loop; exposed for tests). */
  runOnce(): Promise<OutboxRunResult>;
  count(): Promise<number>;
}

const errText = (e: unknown): string =>
  e instanceof Error ? `${e.name}: ${e.message}` : String(e);

export function createOutbox(deps: OutboxDeps): Outbox {
  const { db } = deps;
  const setT = deps.setTimeout ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearT =
    deps.clearTimeout ?? ((h: unknown): void => clearTimeout(h as ReturnType<typeof setTimeout>));

  let blocked = false;
  /** seqs the hub reported missing in its last cursor, not yet resent */
  let pendingMissing: number[] = [];

  const result = (status: OutboxRunStatus, sent = 0, acked = 0): OutboxRunResult => ({
    status,
    sent,
    acked,
  });

  async function markFailed(rows: OutboxRow[], error: string): Promise<void> {
    await db.transaction('rw', db.outbox, async () => {
      for (const r of rows) {
        const cur = await db.outbox.get(r.seq);
        if (cur !== undefined)
          await db.outbox.update(r.seq, { attempts: cur.attempts + 1, lastError: error });
      }
    });
  }

  /** The till's journal head for this batch: last seq + non-training sales after the batch's last seq. */
  async function headFor(batch: JournalEvent[]): Promise<TillHead> {
    const last = await db.journal.orderBy('seq').last();
    const batchLast = batch.reduce((m, e) => Math.max(m, e.seq), 0);
    const unsentSales = await db.journal
      .where('seq')
      .above(batchLast)
      .filter((e) => e.type === 'sale.completed' && !e.training)
      .count();
    return { seq: last?.seq ?? batchLast, unsentSales };
  }

  async function runOnce(): Promise<OutboxRunResult> {
    if (blocked) return result('blocked');
    if (deps.needsRepair?.() === true) return result('needs_repair');
    const client = deps.client();
    if (client === null || deps.connectivity.getSnapshot().state === 'standalone')
      return result('idle');

    let rows = await db.outbox.orderBy('seq').limit(OUTBOX_BATCH).toArray();
    const have = new Set(rows.map((r) => r.seq));
    const wanted = pendingMissing.filter((s) => !have.has(s));
    pendingMissing = [];
    const resentMissing = new Set<number>();
    if (wanted.length > 0 && rows.length < OUTBOX_BATCH) {
      // Resend what the hub says it lacks: re-read from the journal and (re)queue in the outbox.
      const found = (await db.journal.bulkGet(wanted.slice(0, OUTBOX_BATCH - rows.length))).filter(
        (e): e is JournalEvent => e !== undefined,
      );
      if (found.length > 0) {
        const added: OutboxRow[] = found.map((e) => ({
          seq: e.seq,
          eventId: e.eventId,
          attempts: 0,
          lastError: null,
        }));
        await db.outbox.bulkPut(added);
        for (const e of found) resentMissing.add(e.seq);
        rows = [...rows, ...added].sort((a, b) => a.seq - b.seq);
      }
    }
    if (rows.length === 0) return result('drained');

    const events = (await db.journal.bulkGet(rows.map((r) => r.seq))).filter(
      (e): e is JournalEvent => e !== undefined,
    );
    if (events.length === 0) return result('drained');
    const sentRows = rows.filter((r) => events.some((e) => e.seq === r.seq));
    const seqOf = (eventId: string): number | undefined =>
      events.find((e) => e.eventId === eventId)?.seq;

    try {
      const res = await client.postEvents(events, await headFor(events));
      const acked = new Set(res.results.map((r) => r.eventId as string));
      const done = sentRows.filter((r) => acked.has(r.eventId));
      const left = sentRows.filter((r) => !acked.has(r.eventId));
      if (done.length > 0) await db.outbox.bulkDelete(done.map((r) => r.seq)); // outbox only, never journal
      if (left.length > 0) await markFailed(left, 'Not acknowledged by hub');
      pendingMissing = res.cursor.missing.filter((s) => !resentMissing.has(s));
      if (left.length > 0) return result('partial', events.length, done.length);
      const remaining = await db.outbox.count();
      return result(remaining > 0 ? 'more' : 'drained', events.length, done.length);
    } catch (err) {
      if (err instanceof HubError) {
        const c = classifyHubError(err);
        if (c.kind === 'revoked' || c.kind === 'wrong_till' || c.kind === 'unauthorized') {
          // The hub does not recognise this till. Keep every row, stop hammering, wait for a re-pair.
          deps.onNeedsRepair?.();
          return result('needs_repair', events.length, 0);
        }
        if (c.kind === 'retired') {
          // The hub already holds a `till.retired` for this till and takes nothing after it.
          if (deps.isSealed?.() === true) {
            // Sealed till, lost reply: the hub's stored final event is ours when seq and hash match.
            const own = await db.journal.where('type').equals('till.retired').first();
            const head = c.value.head;
            if (
              own !== undefined &&
              head !== undefined &&
              head.seq === own.seq &&
              head.hash === own.hash
            ) {
              await db.outbox.bulkDelete(
                sentRows.filter((r) => r.seq <= own.seq).map((r) => r.seq),
              ); // outbox only
              pendingMissing = [];
              const remaining = await db.outbox.count();
              return result(remaining > 0 ? 'more' : 'drained', events.length, 0);
            }
          }
          blocked = true;
          raiseBlockingError(
            'Hub says this till was retired — call support',
            `till_retired at event ${String(seqOf(c.value.eventId) ?? c.value.eventId)}`,
          );
          return result('blocked', events.length, 0);
        }
        if (c.kind === 'conflict' || c.kind === 'invalid') {
          const seq = seqOf(c.value.eventId);
          const n = seq === undefined ? String(c.value.eventId) : String(seq);
          blocked = true;
          const detail = c.kind === 'conflict' ? c.value.error : c.value.issues.join('; ');
          await markFailed(
            sentRows.filter((r) => r.eventId === c.value.eventId),
            c.kind === 'conflict' ? c.value.error : `invalid_event: ${detail}`,
          );
          raiseBlockingError(
            c.kind === 'conflict'
              ? `Hub has a different record for event ${n} — call support`
              : `Hub rejected event ${n} as invalid — call support`,
            detail,
          );
          return result('blocked', events.length, 0);
        }
      }
      await markFailed(sentRows, errText(err));
      return result('failed', events.length, 0);
    }
  }

  const count = (): Promise<number> => db.outbox.count();

  // ---- loop ------------------------------------------------------------------------------------
  let started = false;
  let timer: unknown = null;
  let inFlight = false;
  let dirty = false;
  let failures = 0;
  let unsubs: Array<() => void> = [];

  const clearTimer = (): void => {
    if (timer !== null) clearT(timer);
    timer = null;
  };

  const schedule = (ms: number): void => {
    clearTimer();
    if (!started) return;
    timer = setT(() => {
      timer = null;
      void cycle();
    }, ms);
  };

  async function cycle(): Promise<void> {
    if (!started) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    try {
      for (;;) {
        dirty = false;
        const r = await runOnce();
        if (!started || r.status === 'blocked' || r.status === 'needs_repair') return;
        if (r.status === 'failed' || r.status === 'partial') {
          failures += 1;
          if (deps.connectivity.getSnapshot().state === 'online') {
            schedule(Math.min(BACKOFF_START_MS * 2 ** (failures - 1), BACKOFF_CAP_MS));
          } // standalone: wait for connectivity.onChange('online')
          return;
        }
        if (r.status === 'idle') {
          if (dirty) continue;
          return;
        }
        failures = 0;
        if (r.status === 'more' || pendingMissing.length > 0 || dirty) continue;
        return;
      }
    } finally {
      inFlight = false;
    }
  }

  const wake = (): void => {
    if (!started) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    failures = 0;
    schedule(0);
  };

  return {
    start() {
      if (started) return () => undefined;
      started = true;
      unsubs = [];
      if (deps.journalSubscribe) unsubs.push(deps.journalSubscribe(wake));
      if (deps.needsRepairSubscribe) {
        unsubs.push(
          deps.needsRepairSubscribe(() => {
            if (deps.needsRepair?.() !== true) wake();
          }),
        );
      }
      unsubs.push(
        deps.connectivity.onChange((s) => {
          if (s === 'online') wake();
        }),
      );
      wake();
      return () => {
        started = false;
        clearTimer();
        for (const u of unsubs) u();
        unsubs = [];
      };
    },
    wake,
    runOnce,
    count,
  };
}

// ---- app-wide wiring ----------------------------------------------------------------------------

let appDb: TillDb | null = null;
let appOutbox: Outbox | null = null;

/** Point the default outbox at the app's Dexie database (call once at boot, before startOutbox). */
export function setOutboxDb(db: TillDb | null): void {
  appDb = db;
  appOutbox = null;
}

function defaultOutbox(): Outbox {
  if (appOutbox !== null) return appOutbox;
  if (appDb === null) throw new Error('Outbox database not set: call setOutboxDb() first');
  appOutbox = createOutbox({
    db: appDb,
    client: () => {
      try {
        return hubClient();
      } catch {
        return null; // hub not configured yet
      }
    },
    connectivity: defaultConnectivity,
    journalSubscribe: (l) => defaultJournal().subscribe(l),
    needsRepair: getNeedsRepair,
    onNeedsRepair: () => void flagNeedsRepair(),
    needsRepairSubscribe: subscribeNeedsRepair,
    isSealed: () => {
      try {
        return defaultJournal().getState().retired;
      } catch {
        return false;
      }
    },
  });
  return appOutbox;
}

export const startOutbox = (): (() => void) => defaultOutbox().start();
export const outboxCount = (): Promise<number> => defaultOutbox().count();

/** Live count of rows waiting to sync (for the status bar). Uses Dexie liveQuery; 0 until the first read. */
export function useOutboxCount(db: TillDb | null = appDb): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (db === null) return undefined;
    const sub = liveQuery(() => db.outbox.count()).subscribe({
      next: setN,
      error: () => undefined,
    });
    return () => sub.unsubscribe();
  }, [db]);
  return n;
}
