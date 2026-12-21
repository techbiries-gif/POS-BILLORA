import { useState } from 'react';
import type { UserId } from '../core';
import { applyPesoKey, pesoValue } from '../shift/pesoEntry';
import { RETIRING_NO_SHIFTS_TEXT, useTillStatus } from '../retire/status';
import { openShift } from '../shift/shift';
import { Button } from '../ui/Button';
import { Keypad } from '../ui/Keypad';
import { Money } from '../ui/Money';
import './shift.css';

export interface ShiftOpenScreenProps {
  actorId: UserId;
  onOpened: (shiftId: string) => void;
}

export function ShiftOpenScreen({ actorId, onOpened }: ShiftOpenScreenProps): React.ReactElement {
  const [buf, setBuf] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blocked = useTillStatus() !== 'active';

  const submit = async (): Promise<void> => {
    if (busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      onOpened(await openShift(pesoValue(buf), actorId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open the shift");
      setBusy(false);
    }
  };

  return (
    <div className="shift">
      <div className="shift__card">
        <h1 className="shift__title">Open shift</h1>
        <p className="shift__help">Count the cash in the drawer and enter the opening float.</p>
        <div className="shift__label" id="float-label">
          Opening float
        </div>
        <div className="shift__amount" aria-labelledby="float-label" role="status">
          <Money value={pesoValue(buf)} />
        </div>
        <Keypad
          autoFocus
          label="Opening float keypad"
          onKey={(k) => {
            if (k === 'Enter') void submit();
            else setBuf((b) => applyPesoKey(b, k));
          }}
        />
        <p className="shift__error" role="alert">
          {blocked ? RETIRING_NO_SHIFTS_TEXT : error}
        </p>
        <Button
          variant="primary"
          size="xl"
          disabled={busy || blocked}
          onClick={() => void submit()}
        >
          Open shift
        </Button>
      </div>
    </div>
  );
}
