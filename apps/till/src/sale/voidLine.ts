import { canVoidLine, type UserId } from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { journal as defaultJournal, type Journal } from '../db/journal';
import { cartStore as defaultCartStore, type CartStore } from './cartStore';

export class VoidLineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoidLineError';
  }
}

export interface VoidLineInput {
  lineId: string;
  /** A `line-void` reason id from master data, or 'other' (then `reasonText` is required). */
  reasonId: string;
  reasonText?: string;
  actorId: UserId;
}

export interface VoidLineDeps {
  journal?: Journal;
  cart?: CartStore;
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
}

export const OTHER_REASON_ID = 'other';

/**
 * Void one line of the open bill. The `line.voided` event is journaled FIRST (so abandoned bills stay
 * monitored); only then is the cart line marked voided. Returns 'cancelled' if a needed supervisor PIN
 * was not given (nothing changes).
 */
export async function voidCartLine(
  input: VoidLineInput,
  deps: VoidLineDeps = {},
): Promise<'voided' | 'cancelled'> {
  const j = deps.journal ?? defaultJournal();
  const cart = deps.cart ?? defaultCartStore();
  const ask = deps.requireSupervisor ?? defaultRequireSupervisor;

  const view = cart.getView();
  if (view === null) throw new VoidLineError('No bill is open');
  const cartLine = view.cart.lines.find((l) => l.lineId === input.lineId);
  if (cartLine === undefined) throw new VoidLineError('That line is no longer on the bill');
  if (cartLine.voided === true) throw new VoidLineError('That line is already voided');
  // Voided lines drop out of core's quote, so capture the priced line before it is voided.
  const line = view.quote.lines.find((l) => l.lineId === input.lineId);
  if (line === undefined) throw new VoidLineError('That line is no longer on the bill');

  if (input.reasonId === '') throw new VoidLineError('Choose a reason');
  const text = input.reasonText?.trim() ?? '';
  const isOther = input.reasonId === OTHER_REASON_ID;
  if (isOther && text === '') throw new VoidLineError('Enter a reason');

  let supervisorId: UserId | undefined;
  if (canVoidLine(cartLine).needsSupervisor) {
    const sup = await ask('Void a line already sent to the kitchen');
    if (sup === null) return 'cancelled';
    supervisorId = sup.supervisorId;
  }

  const cartId = view.cart.cartId;
  await j.appendEvents([
    {
      type: 'line.voided',
      actorId: input.actorId,
      payload: () => ({
        cartId,
        line,
        reasonId: input.reasonId,
        ...(isOther ? { reasonText: text } : {}),
        ...(supervisorId === undefined ? {} : { supervisorId }),
      }),
    },
  ]);
  cart.voidLine(input.lineId, input.reasonId, supervisorId);
  return 'voided';
}
