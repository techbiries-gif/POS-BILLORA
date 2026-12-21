import { useEffect, useState } from 'react';
import type { UserId } from '../core';
import type { Session, VerifyResult } from './session';

const MS_PER_SECOND = 1000;

export type PinOutcome = VerifyResult | 'not-supervisor';

/** The line shown under the PinPad for a failed attempt (never contains the PIN). */
export function pinMessage(outcome: PinOutcome, session: Session, userId: UserId): string {
  switch (outcome) {
    case 'bad-pin': {
      const n = session.triesLeft(userId);
      return `Wrong PIN — ${n} ${n === 1 ? 'try' : 'tries'} left`;
    }
    case 'locked': {
      const s = Math.max(1, Math.ceil(session.lockedForMs(userId) / MS_PER_SECOND));
      return `Locked for ${s} s — too many wrong PINs`;
    }
    case 'no-pin':
      return 'No PIN set — ask a manager';
    case 'not-allowed':
    case 'not-supervisor':
      return 'Not allowed to approve';
    case 'ok':
      return '';
  }
}

/** Re-render once a second while `active` (drives the lockout countdown). */
export function useSecondTick(active: boolean): void {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const h = setInterval(() => setN((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [active]);
}
