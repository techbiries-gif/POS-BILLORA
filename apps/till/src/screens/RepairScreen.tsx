import { useEffect, useId, useState } from 'react';
import { Button } from '../ui/Button';
import { tillDb } from '../db/instance';
import { pairErrorMessage, repair } from '../device/pairing';
import { clearNeedsRepair, countUnsentSales } from '../device/repair';
import { configureHub } from '../sync/hubClient';
import { getMasterData } from '../sync/masterData';
import { defaultLabel, formatPairingCode } from './PairingScreen';
import './pairing.css';

/** " 3 sales on this till have not reached the hub yet; ..." — empty when nothing is waiting. */
export function unsentSentence(n: number): string {
  if (n <= 0) return '';
  return n === 1
    ? ' 1 sale on this till has not reached the hub yet; it is kept safely and will send once the till is paired.'
    : ` ${String(n)} sales on this till have not reached the hub yet; they are kept safely and will send once the till is paired.`;
}

/**
 * Full-screen block shown when the hub stops recognising this till. Selling is unreachable. A manager
 * enters a NEW pairing code for THIS till; unsent sales stay in the outbox and send after pairing.
 * The signed-in session and the open shift survive (they are not touched); the shell simply re-mounts.
 */
export function RepairScreen(): React.ReactElement {
  const codeId = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const tillName = getMasterData()?.till.name ?? 'this till';

  useEffect(() => {
    let live = true;
    void countUnsentSales().then(
      (n) => {
        if (live) setUnsent(n);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const device = await repair(code, defaultLabel().slice(0, 100) || 'Till device', {
        db: tillDb(),
      });
      configureHub(location.origin, device.tillToken);
      clearNeedsRepair(); // wakes the outbox; unsent sales now go under the new token
    } catch (err) {
      setError(pairErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="pairing">
      <form className="pairing__card" onSubmit={(e) => void submit(e)} noValidate>
        <h1 className="pairing__title">This till needs to be paired again</h1>
        <p className="pairing__help">
          {`The store hub no longer recognises ${tillName} (it was removed or replaced in the back office).`}
          {unsentSentence(unsent)}
        </p>
        <label htmlFor={codeId} className="pairing__label">
          Pairing code
        </label>
        <input
          id={codeId}
          className="pairing__input pairing__input--code"
          value={code}
          onChange={(e) => setCode(formatPairingCode(e.target.value))}
          placeholder="XXXXX-XXXXX"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode="text"
          autoFocus
        />
        <p className="pairing__help">Ask a manager for a new pairing code from the back office.</p>
        <div role="alert" className="pairing__error">
          {error}
        </div>
        <Button type="submit" variant="primary" size="xl" disabled={busy || code.length < 11}>
          {busy ? 'Pairing…' : 'Pair till'}
        </Button>
      </form>
    </div>
  );
}
