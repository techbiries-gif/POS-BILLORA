import { useEffect, useRef, useState } from 'react';
import type { StaffUser } from '../core';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { PinPad } from '../ui/PinPad';
import { pinMessage, useSecondTick } from './pinFeedback';
import type { PinOutcome } from './pinFeedback';
import { supervisor as defaultSupervisor, useSupervisorRequest } from './supervisor';
import type { Supervisor } from './supervisor';
import './auth.css';

export const SUPERVISOR_PIN_LENGTH = 4;

export interface SupervisorPromptProps {
  reason: string;
  supervisor: Supervisor;
  onResolve: (r: { supervisorId: string; pin?: string } | null) => void;
}

export function SupervisorPrompt({
  reason,
  supervisor,
  onResolve,
}: SupervisorPromptProps): React.ReactElement {
  const [picked, setPicked] = useState<StaffUser | null>(null);
  const [outcome, setOutcome] = useState<PinOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const padRef = useRef<HTMLDivElement>(null);
  const approvers = supervisor.approvers();
  useSecondTick(outcome === 'locked');

  useEffect(() => {
    if (picked) padRef.current?.querySelector<HTMLElement>('.dl-keypad')?.focus();
  }, [picked]);

  async function submit(pin: string): Promise<void> {
    if (!picked || busy) return;
    setBusy(true);
    const r = await supervisor.verify(picked.id, pin);
    setBusy(false);
    if (r === 'ok') onResolve({ supervisorId: picked.id, pin });
    else setOutcome(r);
  }

  const message =
    picked && outcome && outcome !== 'ok' ? pinMessage(outcome, supervisor.session, picked.id) : '';

  return (
    <Dialog title="Supervisor approval" onClose={() => onResolve(null)}>
      <p className="auth-reason">{reason}</p>
      {picked === null ? (
        <>
          <p className="auth-hint">Who is approving?</p>
          <div className="auth-tiles auth-tiles--compact">
            {approvers.map((u) => (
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
          {approvers.length === 0 ? (
            <p role="alert">No supervisor is available on this till.</p>
          ) : null}
        </>
      ) : (
        <>
          <p className="auth-hint">
            <strong>{picked.name}</strong> — enter PIN
          </p>
          <div ref={padRef}>
            <PinPad
              length={SUPERVISOR_PIN_LENGTH}
              onSubmit={(p) => void submit(p)}
              label="Supervisor PIN"
            />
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
        </>
      )}
      <div className="auth-actions">
        <Button onClick={() => onResolve(null)}>Cancel</Button>
      </div>
    </Dialog>
  );
}

/** Mount once in the shell; shows the pending `requireSupervisor` request, if any. */
export function SupervisorHost({
  supervisor = defaultSupervisor,
}: {
  supervisor?: Supervisor;
}): React.ReactElement | null {
  const req = useSupervisorRequest(supervisor);
  if (!req) return null;
  return (
    <SupervisorPrompt
      key={req.id}
      reason={req.reason}
      supervisor={supervisor}
      onResolve={req.resolve}
    />
  );
}
