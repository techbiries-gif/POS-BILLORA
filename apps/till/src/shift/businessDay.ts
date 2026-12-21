import {
  assertCanSell,
  businessDateFor,
  CoreError,
  type BusinessDate,
  type IsoTimestamp,
  type MasterDataSnapshot,
  type TillState,
} from '../core';
import { journal } from '../db/journal';
import { getMasterData } from '../sync/masterData';

/** Plain text shown when the day's Z is done; `cutoff` is the store's configured 'HH:MM'. */
export const zDoneText = (cutoff: string): string =>
  `Today's Z reading is done. Sales resume after the business-day cut-off at ${cutoff}.`;

/** An event stamped earlier than the last journal entry by more than this blocks selling. */
export const CLOCK_BACKWARDS_TOLERANCE_MS = 2 * 60_000;

export type SellingGate =
  | { ok: true; businessDate: BusinessDate }
  | { ok: false; reason: 'z-pending'; day: BusinessDate }
  | { ok: false; reason: 'z-done'; cutoff: string }
  | { ok: false; reason: 'clock-backwards'; lastAt: IsoTimestamp };

export interface GateDeps {
  state: Pick<TillState, 'inTraining' | 'openBusinessDate' | 'lastZBusinessDate'>;
  master: Pick<MasterDataSnapshot, 'store'>;
  /** occurredAt of the last journal event, if any. */
  lastAt: string | null;
}

const defaultDeps = (): GateDeps => {
  const master = getMasterData();
  if (master === null) throw new Error('Master data not loaded');
  return { state: journal().getState(), master, lastAt: journal().lastOccurredAt() };
};

/**
 * Can this till sell right now? The business date comes from core (fixed per-store cut-off) and
 * the Z rule is core's `assertCanSell`. The only comparison done here is the clock-backwards
 * guard (Review Focus 3), which applies in training mode too.
 */
export function sellingGate(now: Date, deps: GateDeps = defaultDeps()): SellingGate {
  const { state, master, lastAt } = deps;
  if (lastAt !== null && now.getTime() < Date.parse(lastAt) - CLOCK_BACKWARDS_TOLERANCE_MS) {
    return { ok: false, reason: 'clock-backwards', lastAt: lastAt as IsoTimestamp };
  }
  const businessDate = businessDateFor(
    now.toISOString() as IsoTimestamp,
    master.store.businessDayCutoff,
  );
  try {
    assertCanSell(state, businessDate);
  } catch (err) {
    if (err instanceof CoreError && err.code === 'Z_REQUIRED' && state.openBusinessDate !== null) {
      return { ok: false, reason: 'z-pending', day: state.openBusinessDate };
    }
    if (err instanceof CoreError && err.code === 'Z_DONE_FOR_DAY') {
      return { ok: false, reason: 'z-done', cutoff: master.store.businessDayCutoff };
    }
    throw err;
  }
  return { ok: true, businessDate };
}
