import { verifyPin } from '../core';
import type { StaffUser } from '../core';

export type PinCheck = 'ok' | 'bad-pin' | 'no-pin';

/**
 * The only PIN code in the till: a thin wrapper over core's PBKDF2 verifier.
 * Fails closed — core's `verifyPin` never throws and returns false for any hash
 * it does not recognise. A user with no PIN set can never pass.
 */
export async function checkPin(pin: string, user: StaffUser): Promise<PinCheck> {
  if (user.pinHash === null) return 'no-pin';
  return (await verifyPin(pin, user.pinHash)) ? 'ok' : 'bad-pin';
}
