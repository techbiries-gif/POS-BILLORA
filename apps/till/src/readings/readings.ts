import {
  businessDateFor,
  computeXReading,
  computeZReading,
  type BusinessDate,
  type IsoTimestamp,
  type JournalEvent,
  type UserId,
  type XReading,
  type ZReading,
} from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import type { TillDb } from '../db/schema';
import type { PrintOptions } from '../print/printer';

export const TRAINING_READING_MESSAGE = 'Not available in training mode';

export class ReadingError extends Error {
  constructor(
    public readonly code: 'TRAINING_MODE' | 'SHIFT_OPEN' | 'Z_DONE' | 'CLOCK_BEHIND' | 'CANCELLED',
    message: string,
  ) {
    super(message);
    this.name = 'ReadingError';
  }
}

/** A journal timestamp in store time (Philippines), plain words for the cashier. */
const formatLocal = (iso: string): string =>
  new Date(iso).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

export interface ReadingDeps {
  actorId: UserId;
  journal?: Journal;
  db?: TillDb;
  now?: () => Date;
  /** Print hook; failures never undo the reading (the print queue surfaces them). */
  printEvent?: (e: JournalEvent, opts?: PrintOptions) => Promise<unknown>;
}

export interface XReadingResult {
  reading: XReading;
  /** The journaled `reading.x` event (what gets printed). */
  event: JournalEvent;
}

/**
 * X reading: core's `computeXReading` over the whole journal (core itself windows by journal
 * position, never by time: from the last `reading.z`, or the one shift when `shiftId` is given), journaled as `reading.x`, then printed.
 * No counter reset; allowed any time except training mode.
 */
export async function runXReadingFull(
  scope: { shiftId?: string },
  deps: ReadingDeps,
): Promise<XReadingResult> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const now = deps.now ?? (() => new Date());
  const state = j.getState();
  if (state.inTraining) throw new ReadingError('TRAINING_MODE', TRAINING_READING_MESSAGE);

  const events = await db.journal.orderBy('seq').toArray();
  const reading = computeXReading(events, {
    ...(scope.shiftId !== undefined ? { shiftId: scope.shiftId } : {}),
    readingNo: state.xCounter + 1,
    to: now().toISOString() as IsoTimestamp,
  });
  const written = await j.appendEvents([
    { type: 'reading.x', actorId: deps.actorId, payload: () => ({ reading }) },
  ]);
  const event = written.find((e) => e.type === 'reading.x');
  if (event === undefined) throw new Error('reading.x was not journaled');
  if (deps.printEvent !== undefined) {
    try {
      await deps.printEvent(event, { actorId: deps.actorId });
    } catch {
      // Print failures are surfaced by the print queue; the reading stays journaled.
    }
  }
  return { reading, event };
}

export async function runXReading(
  scope: { shiftId?: string },
  deps: ReadingDeps,
): Promise<XReading> {
  return (await runXReadingFull(scope, deps)).reading;
}

export interface ZReadingDeps extends ReadingDeps {
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
}

export interface ZReadingResult {
  reading: ZReading;
  /** The journaled `reading.z` event (what gets printed). */
  event: JournalEvent;
}

/**
 * The business day a Z would close now: the open day with live sales, otherwise the current
 * business date (a zero Z).
 */
export function dayToClose(
  state: { openBusinessDate: BusinessDate | null },
  now: Date,
  cutoff: string,
): BusinessDate {
  return state.openBusinessDate ?? businessDateFor(now.toISOString() as IsoTimestamp, cutoff);
}

/**
 * Z reading: once per business day per till. Refused in training, with a shift open, or for a day
 * already Z-read; needs a supervisor PIN. Core's `computeZReading` supplies the counters and the
 * grand total (nothing is editable here); journaled as `reading.z`, then printed.
 */
export async function runZReadingFull(
  businessDate: BusinessDate,
  deps: ZReadingDeps,
): Promise<ZReadingResult> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const now = deps.now ?? (() => new Date());
  // The cheap refusals run twice: before the prompt (fail fast, no PIN asked for a Z that cannot
  // run) and again after approval, because the till can change while the dialog is open.
  const refuseIfBlocked = (): void => {
    const state = j.getState();
    if (state.inTraining) throw new ReadingError('TRAINING_MODE', TRAINING_READING_MESSAGE);
    if (state.openShiftId !== null) {
      throw new ReadingError('SHIFT_OPEN', 'Close the open shift first');
    }
    if (state.lastZBusinessDate === businessDate) {
      throw new ReadingError('Z_DONE', `The Z reading for ${businessDate} is already done`);
    }
  };
  refuseIfBlocked();
  // The Z covers the journal by position, but its printed times come from the clock: refuse while
  // the clock is behind the last journal event (stepped back by an NTP fix or a manual change).
  const early = await db.journal.orderBy('seq').toArray();
  const lastAt = early[early.length - 1]?.occurredAt;
  if (lastAt !== undefined && now().getTime() < Date.parse(lastAt)) {
    throw new ReadingError(
      'CLOCK_BEHIND',
      `The till clock is behind the last sale (${formatLocal(lastAt)}). Fix the date and time before the Z reading.`,
    );
  }
  const approval = await (deps.requireSupervisor ?? defaultRequireSupervisor)(
    `Run the Z reading for ${businessDate}`,
  );
  if (approval === null) throw new ReadingError('CANCELLED', 'Z reading cancelled');

  // Anything journaled while the PIN dialog was open (a late print result, a synced event, another
  // tab) must be inside this Z, so re-check and read the journal fresh now.
  refuseIfBlocked();
  const events = await db.journal.orderBy('seq').toArray();
  const reading = computeZReading(events, {
    businessDate,
    to: now().toISOString() as IsoTimestamp,
  });
  const written = await j.appendEvents([
    { type: 'reading.z', actorId: deps.actorId, payload: () => ({ reading }) },
  ]);
  const event = written.find((e) => e.type === 'reading.z');
  if (event === undefined) throw new Error('reading.z was not journaled');
  if (deps.printEvent !== undefined) {
    try {
      await deps.printEvent(event, { actorId: deps.actorId });
    } catch {
      // Print failures are surfaced by the print queue; the Z stays journaled.
    }
  }
  return { reading, event };
}

export async function runZReading(
  businessDate: BusinessDate,
  deps: ZReadingDeps,
): Promise<ZReading> {
  return (await runZReadingFull(businessDate, deps)).reading;
}
