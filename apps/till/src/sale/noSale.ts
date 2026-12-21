import {
  NO_SALE_NOTE_MAX,
  NO_SALE_REASONS,
  type EventId,
  type IsoTimestamp,
  type NoSaleReason,
  type UserId,
} from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { journal as defaultJournal, type Journal } from '../db/journal';
import { uuidv7 } from '../ids';
import { printNoSale as defaultPrintNoSale, type PendingNoSale } from '../print/printer';
import type { PrintOutcome } from '../print/printer';

export type NoSaleRefusal =
  'NO_SHIFT' | 'TRAINING' | 'REASON_REQUIRED' | 'NOTE_REQUIRED' | 'NOTE_TOO_LONG';

/** A no-sale the till will not do; the message is safe to show the cashier. Nothing was asked or written. */
export class NoSaleRefused extends Error {
  constructor(
    public readonly code: NoSaleRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'NoSaleRefused';
  }
}

const MESSAGES: Record<NoSaleRefusal, string> = {
  NO_SHIFT: 'Open a shift before opening the drawer',
  TRAINING: 'Training mode: the drawer does not open',
  REASON_REQUIRED: 'Choose a reason',
  NOTE_REQUIRED: 'Describe the reason',
  NOTE_TOO_LONG: `Keep the note to ${String(NO_SALE_NOTE_MAX)} characters`,
};

const refusal = (code: NoSaleRefusal): NoSaleRefused => new NoSaleRefused(code, MESSAGES[code]);

export interface NoSaleDeps {
  actorId: UserId;
  journal?: Journal;
  now?: () => Date;
  newEventId?: () => EventId;
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
  printNoSale?: (p: PendingNoSale) => Promise<PrintOutcome>;
}

/** 'opened': printed, kicked and journaled. 'cancelled': the supervisor prompt was dismissed. 'not-opened': the print did not complete (the printer already told the cashier why); nothing journaled. */
export type NoSaleResult = 'opened' | 'cancelled' | 'not-opened';

/**
 * "No sale": open the drawer without a sale, after a supervisor PIN and a reason. Order: validate (no
 * shift / training / reason / note: nothing asked), supervisor PIN, then FIX the would-be `drawer.opened`
 * payload (slip time included) and print the NO SALE slip with the kick from exactly that payload. Only a
 * confirmed print journals `drawer.opened` (with that same payload) beside its `print.result`, so the
 * journal never claims an open that did not happen, and what printed is core's rendering of the event.
 * Training: refused up front (no PIN, no slip, no drawer, nothing journaled), as training sales never kick.
 */
export async function noSale(
  input: { reason: NoSaleReason; note?: string },
  deps: NoSaleDeps,
): Promise<NoSaleResult> {
  const j = deps.journal ?? defaultJournal();
  const now = deps.now ?? ((): Date => new Date());
  const ask = deps.requireSupervisor ?? defaultRequireSupervisor;
  const print = deps.printNoSale ?? defaultPrintNoSale;

  const state = j.getState();
  if (state.openShiftId === null) throw refusal('NO_SHIFT');
  if (state.inTraining) throw refusal('TRAINING');
  if (!NO_SALE_REASONS.includes(input.reason)) throw refusal('REASON_REQUIRED');
  const note = input.reason === 'other' ? (input.note ?? '').trim() : '';
  if (input.reason === 'other' && note === '') throw refusal('NOTE_REQUIRED');
  if (note.length > NO_SALE_NOTE_MAX) throw refusal('NOTE_TOO_LONG');

  const sup = await ask('Open the cash drawer (no sale)');
  if (sup === null) return 'cancelled';

  const pending: PendingNoSale = {
    eventId: (deps.newEventId ?? ((): EventId => uuidv7() as EventId))(),
    actorId: deps.actorId,
    payload: {
      reason: 'no-sale',
      supervisorId: sup.supervisorId,
      noSaleReason: input.reason,
      ...(note === '' ? {} : { note }),
      slipAt: now().toISOString() as IsoTimestamp,
    },
  };
  const outcome = await print(pending);
  return outcome === 'printed' ? 'opened' : 'not-opened';
}
