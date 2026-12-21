import { useId, useState } from 'react';
import { Button } from '../ui/Button';
import {
  JournalMismatchError,
  pair,
  pairErrorMessage,
  type DeviceIdentity,
} from '../device/pairing';
import { raiseBlockingError } from './blockingError';
import './pairing.css';

/** Uppercase, strip anything but letters/digits, max 10 chars, dash after the 5th. */
export function formatPairingCode(raw: string): string {
  const s = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
  return s.length > 5 ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
}

export const defaultLabel = (): string =>
  (typeof navigator === 'undefined' ? '' : navigator.platform) || 'Till device';

export function PairingScreen({
  onPaired,
}: {
  onPaired: (identity: DeviceIdentity) => void;
}): React.ReactElement {
  const codeId = useId();
  const labelId = useId();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState(defaultLabel);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onPaired(await pair(code, label.trim().slice(0, 100) || 'Till device'));
    } catch (err) {
      if (err instanceof JournalMismatchError) raiseBlockingError(err.message);
      else setError(pairErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="pairing">
      <form className="pairing__card" onSubmit={(e) => void submit(e)} noValidate>
        <h1 className="pairing__title">Pair this till</h1>
        <p className="pairing__help">
          Enter the pairing code from the back office (Stores → Tills).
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
        <label htmlFor={labelId} className="pairing__label">
          Device name
        </label>
        <input
          id={labelId}
          className="pairing__input"
          value={label}
          maxLength={100}
          onChange={(e) => setLabel(e.target.value)}
          autoComplete="off"
        />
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
