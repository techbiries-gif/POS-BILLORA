/**
 * Sealing a retiring till. Once the till is `retiring`, has no open shift, is not in training and every
 * journal event is acknowledged by the hub (the outbox is empty: a row is removed only on acknowledgement),
 * the till journals ONE terminal `till.retired` event and sends it like any other. The journal itself is the
 * source of truth against doing it twice (core refuses anything after it; a second try becomes a no-op), so
 * a reload or a second evaluation can never add another one, and nothing is ever journaled after it.
 */
import { liveQuery } from 'dexie';
import { CoreError, type TillState, type TillStatus, type UserId } from '../core';
import type { TillDb } from '../db/schema';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import { subscribeMasterData } from '../sync/masterData';
import { currentTillStatus } from './status';

export type SealOutcome =
  'sealed' | 'not_retiring' | 'already_sealed' | 'shift_open' | 'training' | 'records_unsent';

export interface SealDeps {
  db: TillDb;
  journal: () => Journal;
  status: () => TillStatus;
}

/** The last non-training sale invoice's document number (journal order), or null. */
export function lastInvoiceDocumentNo(state: TillState): string | null {
  let last: string | null = null;
  for (const inv of state.invoicesById.values()) if (!inv.training) last = inv.documentNo;
  return last;
}

export async function sealIfReady(deps: SealDeps): Promise<SealOutcome> {
  if (deps.status() !== 'retiring') return 'not_retiring';
  const j = deps.journal();
  const before = j.getState();
  if (before.retired) return 'already_sealed';
  if (before.openShiftId !== null) return 'shift_open';
  if (before.inTraining) return 'training';
  if ((await deps.db.outbox.count()) > 0) return 'records_unsent';
  // Re-read after the await: a sale or shift may have been journaled meanwhile.
  const state = j.getState();
  if (state.retired) return 'already_sealed';
  if (state.lastSeq !== before.lastSeq || state.openShiftId !== null) return 'records_unsent';
  const last = await deps.db.journal.orderBy('seq').last();
  const actorId = (last?.actorId ?? 'till') as UserId;
  try {
    await j.appendEvents([
      {
        type: 'till.retired',
        actorId,
        payload: () => ({ lastInvoiceDocumentNo: lastInvoiceDocumentNo(state) }),
      },
    ]);
  } catch (err) {
    if (err instanceof CoreError && err.code === 'TILL_RETIRED') return 'already_sealed';
    throw err;
  }
  return 'sealed';
}

/**
 * Evaluate sealing whenever the journal, master data or the outbox changes. One evaluation runs at a time
 * (a change during a run triggers one more). Returns stop().
 */
export function startSealer(
  deps: SealDeps = { db: tillDb(), journal: defaultJournal, status: currentTillStatus },
  subscribe: Array<(l: () => void) => () => void> = [
    (l) => defaultJournal().subscribe(l),
    subscribeMasterData,
  ],
): () => void {
  let running = false;
  let again = false;
  let stopped = false;
  const evaluate = (): void => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    void sealIfReady(deps)
      .catch(() => undefined) // a journal write failure already raised the blocking error
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          evaluate();
        }
      });
  };
  const unsubs = subscribe.map((s) => s(evaluate));
  const sub = liveQuery(() => deps.db.outbox.count()).subscribe({
    next: evaluate,
    error: () => undefined,
  });
  evaluate();
  return () => {
    stopped = true;
    for (const u of unsubs) u();
    sub.unsubscribe();
  };
}
