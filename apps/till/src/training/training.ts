import type { UserId } from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { journal as defaultJournal, type Journal } from '../db/journal';
import { cartStore as defaultCartStore, type CartStore } from '../sale/cartStore';

export const TRAINING_BANNER_TEXT = 'TRAINING MODE — nothing here is a real sale';

export class TrainingError extends Error {
  constructor(
    public readonly code: 'BILL_OPEN' | 'ALREADY_TRAINING' | 'NOT_TRAINING',
    message: string,
  ) {
    super(message);
    this.name = 'TrainingError';
  }
}

export interface TrainingDeps {
  actorId: UserId;
  journal?: Journal;
  cart?: CartStore;
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
}

const billHasLiveLines = (cart: CartStore): boolean => {
  const view = cart.getView();
  return view !== null && view.cart.lines.some((l) => l.voided !== true);
};

async function toggle(
  type: 'training.started' | 'training.ended',
  reason: string,
  deps: TrainingDeps,
): Promise<boolean> {
  const j = deps.journal ?? defaultJournal();
  const cart = deps.cart ?? defaultCartStore();
  const starting = type === 'training.started';
  if (billHasLiveLines(cart)) {
    throw new TrainingError('BILL_OPEN', 'Finish or clear the current bill first');
  }
  const inTraining = j.getState().inTraining;
  if (starting && inTraining)
    throw new TrainingError('ALREADY_TRAINING', 'Already in training mode');
  if (!starting && !inTraining) throw new TrainingError('NOT_TRAINING', 'Not in training mode');
  const approval = await (deps.requireSupervisor ?? defaultRequireSupervisor)(reason);
  if (approval === null) return false; // cancelled: nothing written
  const { supervisorId } = approval;
  await j.appendEvents([{ type, actorId: deps.actorId, payload: () => ({ supervisorId }) }]);
  return true;
}

/** Enter training mode (supervisor PIN, empty bill). Resolves false when the prompt is cancelled. */
export const startTraining = (deps: TrainingDeps): Promise<boolean> =>
  toggle('training.started', 'Start training mode', deps);

/** Leave training mode (supervisor PIN, empty bill). Resolves false when the prompt is cancelled. */
export const endTraining = (deps: TrainingDeps): Promise<boolean> =>
  toggle('training.ended', 'End training mode', deps);
