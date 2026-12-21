import { useEffect, useRef, useState } from 'react';
import type { StaffUser } from '../core';
import { pinMessage, useSecondTick } from '../auth/pinFeedback';
import type { PinOutcome } from '../auth/pinFeedback';
import { session } from '../auth/session';
import { Button } from '../ui/Button';
import { PinPad } from '../ui/PinPad';
import { refreshMasterData, useMasterData } from '../sync/masterData';
import { NoMasterDataScreen } from './NoMasterDataScreen';
import '../auth/auth.css';

/**
 * Staff sign-in: pick your name, then the 4-digit PIN. The PinPad auto-submits at 4 digits and
 * takes physical-keyboard digits without clicking (the pad is focused). Longer PINs are not
 * supported in R1 (all issued PINs are 4 digits).
 */
export const LOGIN_PIN_LENGTH = 4;

export function LoginScreen(): React.ReactElement {
  const master = useMasterData();
  const [picked, setPicked] = useState<StaffUser | null>(null);
  const [outcome, setOutcome] = useState<PinOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const padRef = useRef<HTMLDivElement>(null);
  useSecondTick(outcome === 'locked');

  useEffect(() => {
    if (picked) padRef.current?.querySelector<HTMLElement>('.dl-keypad')?.focus();
  }, [picked]);

  if (master === null) return <NoMasterDataScreen onRetry={() => void refreshMasterData()} />;

  const staff = master.users.filter((u) => u.active).sort((a, b) => a.name.localeCompare(b.name));

  async function submit(pin: string): Promise<void> {
    if (!picked || busy) return;
    setBusy(true);
    const r = await session.login(picked.id, pin);
    setBusy(false);
    if (r !== 'ok') setOutcome(r);
    // on 'ok' the session store changes and the shell moves on
  }

  const stillLocked = picked !== null && outcome === 'locked' && session.lockedForMs(picked.id) > 0;
  const message =
    picked && outcome && outcome !== 'ok'
      ? stillLocked || outcome !== 'locked'
        ? pinMessage(outcome, session, picked.id)
        : ''
      : '';

  return (
    <div className="login">
      <h1 className="login__title">Login</h1>
      {picked === null ? (
        <>
          <p className="auth-hint">Tap your name.</p>
          <div className="auth-tiles">
            {staff.map((u) => (
              <button
                key={u.id}
                type="button"
                className="auth-tile"
                onClick={() => {
                  setPicked(u);
                  setOutcome(null);
                }}
              >
                <span className="auth-tile__name">{u.name}</span>
                <span className="auth-tile__role">{u.role}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="login__pad">
          <p className="auth-hint">
            <strong>{picked.name}</strong> — enter your PIN
          </p>
          <div ref={padRef}>
            <PinPad length={LOGIN_PIN_LENGTH} onSubmit={(p) => void submit(p)} label="PIN" />
          </div>
          <p role="alert" className="auth-error">
            {message}
          </p>
          <Button
            onClick={() => {
              setPicked(null);
              setOutcome(null);
            }}
          >
            Back
          </Button>
        </div>
      )}
    </div>
  );
}
