import { useState } from 'react';
import { sub, ZERO, type UserId } from '../core';
import { applyPesoKey, pesoValue } from '../shift/pesoEntry';
import { closeShift, type CloseResult } from '../shift/shift';
import { printEvent } from '../print/printer';
import { Button } from '../ui/Button';
import { Keypad } from '../ui/Keypad';
import { Money } from '../ui/Money';
import './shift.css';

export interface ShiftCloseScreenProps {
  actorId: UserId;
  onClosed: (result: CloseResult) => void;
}

export function ShiftCloseScreen({ actorId, onClosed }: ShiftCloseScreenProps): React.ReactElement {
  const [buf, setBuf] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CloseResult | null>(null);

  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setResult(
        await closeShift(pesoValue(buf), actorId, {
          printEvent: (e) => printEvent(e, { actorId }),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't close the shift");
      setBusy(false);
    }
  };

  if (result !== null) {
    const v = result.variance;
    const tone = v === ZERO ? 'ok' : v > ZERO ? 'over' : 'short';
    const label = v === ZERO ? 'Balanced' : v > ZERO ? 'Over' : 'Short';
    return (
      <div className="shift">
        <div className="shift__card">
          <h1 className="shift__title">Shift closed</h1>
          <dl className="shift__rows">
            <div className="shift__row">
              <dt>Expected cash</dt>
              <dd>
                <Money value={result.expectedCash} />
              </dd>
            </div>
            <div className="shift__row">
              <dt>Declared cash</dt>
              <dd>
                <Money value={result.declaredCash} />
              </dd>
            </div>
            <div className={`shift__row shift__row--${tone}`} data-testid="variance">
              <dt>{label}</dt>
              <dd>
                <Money value={v < ZERO ? sub(ZERO, v) : v} />
              </dd>
            </div>
          </dl>
          <Button variant="primary" size="xl" onClick={() => onClosed(result)}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="shift">
      <div className="shift__card">
        <h1 className="shift__title">Close shift</h1>
        <p className="shift__help">Count the cash in the drawer and enter the total.</p>
        <div className="shift__label" id="declared-label">
          Declared cash
        </div>
        <div className="shift__amount" aria-labelledby="declared-label" role="status">
          <Money value={pesoValue(buf)} />
        </div>
        <Keypad
          autoFocus
          label="Declared cash keypad"
          onKey={(k) => {
            if (k === 'Enter') void submit();
            else setBuf((b) => applyPesoKey(b, k));
          }}
        />
        <p className="shift__error" role="alert">
          {error}
        </p>
        <Button variant="primary" size="xl" disabled={busy} onClick={() => void submit()}>
          Close shift
        </Button>
      </div>
    </div>
  );
}
