import {
  businessDateFor,
  computeShiftCash,
  computeXReading,
  sub,
  type Centavos,
  type IsoTimestamp,
  type JournalEvent,
  type UserId,
} from '../core';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type EventDraft, type Journal } from '../db/journal';
import type { TillDb } from '../db/schema';
import { uuidv7 } from '../ids';

import { getMasterData } from '../sync/masterData';
import { zDoneText } from './businessDay';
import { canStartSale, RETIRING_NO_SHIFTS_TEXT } from '../retire/status';

export class ShiftError extends Error {
  constructor(
    public readonly code:
      'SHIFT_ALREADY_OPEN' | 'NO_OPEN_SHIFT' | 'TILL_RETIRING' | 'Z_DONE_FOR_DAY',
    message: string,
  ) {
    super(message);
    this.name = 'ShiftError';
  }
}

export interface ShiftDeps {
  /** Test seam; default: the till may open a shift only while its status is `active`. */
  canOpen?: () => boolean;
  /** Test seam; default: the store's business-day cut-off from master data. */
  cutoff?: () => string | null;
  journal?: Journal;
  db?: TillDb;
  now?: () => Date;
  /** Print hook (Task 15 wires this). Failures never block closing the shift. */
  printEvent?: (e: JournalEvent) => Promise<unknown>;
}

export interface CloseResult {
  shiftId: string;
  declaredCash: Centavos;
  expectedCash: Centavos;
  /** declared minus expected (core `sub`): positive = over, negative = short. */
  variance: Centavos;
  /** The shift X reading event; null in training mode (core disallows readings there). */
  xReadingEvent: JournalEvent | null;
}

export async function openShift(
  openingFloat: Centavos,
  actorId: UserId,
  deps: ShiftDeps = {},
): Promise<string> {
  const j = deps.journal ?? defaultJournal();
  if (!(deps.canOpen ?? canStartSale)()) {
    throw new ShiftError('TILL_RETIRING', RETIRING_NO_SHIFTS_TEXT);
  }
  if (j.getState().openShiftId !== null) {
    throw new ShiftError('SHIFT_ALREADY_OPEN', 'A shift is already open on this till');
  }
  const state = j.getState();
  const cutoff = (deps.cutoff ?? (() => getMasterData()?.store.businessDayCutoff ?? null))();
  if (!state.inTraining && state.lastZBusinessDate !== null && cutoff !== null) {
    const now = (deps.now ?? (() => new Date()))();
    const today = businessDateFor(now.toISOString() as IsoTimestamp, cutoff);
    if (today <= state.lastZBusinessDate) {
      throw new ShiftError('Z_DONE_FOR_DAY', zDoneText(cutoff));
    }
  }
  const shiftId = uuidv7();
  await j.appendEvents([
    { type: 'shift.opened', actorId, payload: () => ({ shiftId, openingFloat }) },
  ]);
  return shiftId;
}

export async function closeShift(
  declaredCash: Centavos,
  actorId: UserId,
  deps: ShiftDeps = {},
): Promise<CloseResult> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const now = deps.now ?? (() => new Date());
  const state = j.getState();
  const shiftId = state.openShiftId;
  if (shiftId === null) throw new ShiftError('NO_OPEN_SHIFT', 'No shift is open');

  const events = await db.journal.orderBy('seq').toArray();
  const { expectedCash } = computeShiftCash(events, shiftId);
  const drafts: EventDraft[] = [
    { type: 'shift.closed', actorId, payload: () => ({ shiftId, declaredCash, expectedCash }) },
  ];
  if (!state.inTraining) {
    const reading = computeXReading(events, {
      shiftId,
      readingNo: state.xCounter + 1,
      to: now().toISOString() as IsoTimestamp,
    });
    drafts.push({ type: 'reading.x', actorId, payload: () => ({ reading }) });
  }
  const written = await j.appendEvents(drafts);
  const xReadingEvent = written.find((e) => e.type === 'reading.x') ?? null;
  if (xReadingEvent !== null && deps.printEvent !== undefined) {
    try {
      await deps.printEvent(xReadingEvent);
    } catch {
      // Print failures are surfaced by the print queue (Task 15); the shift stays closed.
    }
  }
  return {
    shiftId,
    declaredCash,
    expectedCash,
    variance: sub(declaredCash, expectedCash),
    xReadingEvent,
  };
}
