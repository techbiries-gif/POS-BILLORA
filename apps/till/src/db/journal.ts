import {
  applyEvent,
  businessDateFor,
  foldTillState,
  makeEvent,
  nextSerial,
  sealEvent,
  verifyChain,
  CoreError,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type EventType,
  type IsoTimestamp,
  type JournalEvent,
  type PayloadByType,
  type SeriesKind,
  type StoreId,
  type TillId,
  type TillState,
  type UserId,
} from '../core';
import { BLOCKING_MESSAGES, raiseBlockingError } from '../screens/blockingError';
import type { OutboxRow, TillDb } from './schema';
import { createTillStateStore, useTillStateOf, type TillStateStore } from './tillState';

export class JournalWriteError extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super("Couldn't save to this device");
    this.name = 'JournalWriteError';
    this.cause = cause;
  }
}

export class JournalIntegrityError extends Error {
  constructor(
    public readonly index: number,
    public readonly reason: string,
  ) {
    super('Journal integrity check failed');
    this.name = 'JournalIntegrityError';
  }
}

export interface Serials {
  next: (kind: SeriesKind) => number;
  /** The envelope's own stamp, so a payload (e.g. an invoice) can carry exactly the same values. */
  occurredAt: IsoTimestamp;
  businessDate: BusinessDate;
  inTraining: boolean;
}

export interface EventDraft {
  type: EventType;
  payload: (serials: Serials) => PayloadByType[EventType];
  actorId: UserId;
  /** Use this id instead of a fresh one (a no-sale slip is printed, and referenced, before it is journaled). */
  eventId?: EventId;
}

export interface JournalDeps {
  identity: () => { businessId: BusinessId; storeId: StoreId; tillId: TillId };
  /** Store business-day cut-off 'HH:MM' from master data. */
  cutoff: () => string;
  now: () => Date;
  newEventId: () => EventId;
}

export interface Journal {
  /** Fold the stored journal into memory (call at boot, after verifyJournalAtBoot). */
  load(): Promise<TillState>;
  appendEvents(drafts: EventDraft[]): Promise<JournalEvent[]>;
  verifyJournalAtBoot(): Promise<void>;
  getState(): TillState;
  /** occurredAt of the newest journal event (null when empty); used by the clock-backwards guard. */
  lastOccurredAt(): string | null;
  subscribe(listener: () => void): () => void;
  readonly store: TillStateStore;
}

export const createJournal = (db: TillDb, deps: JournalDeps): Journal => {
  const store = createTillStateStore();
  let queue: Promise<unknown> = Promise.resolve();
  let lastAt: string | null = null;

  const readAll = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

  const load = async (): Promise<TillState> => {
    const rows = await readAll();
    const s = foldTillState(rows);
    lastAt = rows[rows.length - 1]?.occurredAt ?? null;
    store.set(s);
    return s;
  };

  const run = async (drafts: EventDraft[]): Promise<JournalEvent[]> => {
    if (drafts.length === 0) return [];
    let working: TillState = store.get();
    const written: JournalEvent[] = [];
    try {
      await db.transaction('rw', db.journal, db.outbox, async () => {
        written.length = 0;
        const last = await db.journal.orderBy('seq').last();
        const storedSeq = last?.seq ?? 0;
        const storedHash = last?.hash ?? working.lastHash;
        if (
          storedSeq !== working.lastSeq ||
          (last !== undefined && storedHash !== working.lastHash)
        ) {
          working = foldTillState(await readAll());
        }
        const id = deps.identity();
        for (const d of drafts) {
          const occurredAt = deps.now().toISOString();
          const businessDate = businessDateFor(occurredAt as never, deps.cutoff());
          const serials: Serials = {
            next: (kind) => nextSerial(working, kind),
            occurredAt: occurredAt as IsoTimestamp,
            businessDate,
            inTraining: working.inTraining,
          };
          const sealed = sealEvent(
            { seq: working.lastSeq, hash: working.lastHash },
            makeEvent(d.type, d.payload(serials) as never, {
              eventId: d.eventId ?? deps.newEventId(),
              businessId: id.businessId,
              storeId: id.storeId,
              tillId: id.tillId,
              occurredAt: occurredAt as never,
              businessDate,
              actorId: d.actorId,
              training: working.inTraining,
            }),
          );
          // applyEvent validates the sequence (training rules, chain) and advances serials.
          working = applyEvent(working, sealed);
          written.push(sealed);
        }
        await db.journal.bulkAdd(written);
        const outbox: OutboxRow[] = written.map((e) => ({
          seq: e.seq,
          eventId: e.eventId,
          attempts: 0,
          lastError: null,
        }));
        await db.outbox.bulkAdd(outbox);
      });
    } catch (err) {
      if (err instanceof CoreError) throw err;
      raiseBlockingError(
        BLOCKING_MESSAGES.writeFailed,
        err instanceof Error ? `${err.name}: ${err.message}` : undefined,
      );
      throw new JournalWriteError(err);
    }
    lastAt = written[written.length - 1]?.occurredAt ?? lastAt;
    store.set(working);
    return written;
  };

  const appendEvents = (drafts: EventDraft[]): Promise<JournalEvent[]> => {
    const p = queue.then(() => run(drafts));
    queue = p.catch(() => undefined);
    return p;
  };

  const verifyJournalAtBoot = async (): Promise<void> => {
    const rows = await readAll();
    const res = verifyChain(rows);
    if (!res.ok) {
      raiseBlockingError(BLOCKING_MESSAGES.integrity, `event ${String(res.index)}: ${res.reason}`);
      throw new JournalIntegrityError(res.index, res.reason);
    }
  };

  return {
    load,
    appendEvents,
    verifyJournalAtBoot,
    getState: store.get,
    lastOccurredAt: () => lastAt,
    subscribe: store.subscribe,
    store,
  };
};

let defaultJournal: Journal | null = null;

export const setJournal = (j: Journal | null): void => {
  defaultJournal = j;
};

export const journal = (): Journal => {
  if (defaultJournal === null) throw new Error('Journal not initialised');
  return defaultJournal;
};

export const useTillState = (): TillState => useTillStateOf(journal().store);
