import { useId, useState } from 'react';
import { NO_SALE_NOTE_MAX, NO_SALE_REASONS, NO_SALE_REASON_LABEL, type UserId } from '../core';
import type { NoSaleReason } from '../core';
import { noSale, type NoSaleDeps } from '../sale/noSale';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import './noSale.css';

export interface NoSaleDialogProps {
  actorId: UserId;
  /** Called when the drawer opened (print confirmed and journaled). */
  onOpened: () => void;
  onClose: () => void;
  /** Tests only. */
  deps?: Omit<NoSaleDeps, 'actorId'>;
}

export function NoSaleDialog({
  actorId,
  onOpened,
  onClose,
  deps,
}: NoSaleDialogProps): React.ReactElement {
  const group = useId();
  const [reason, setReason] = useState<NoSaleReason | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const isOther = reason === 'other';
  const ready = reason !== '' && (!isOther || note.trim() !== '');

  const confirm = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await noSale({ reason, ...(isOther ? { note } : {}) }, { ...deps, actorId });
      if (res === 'opened') onOpened();
      else if (res === 'not-opened')
        setError('The drawer did not open — check the printer, then try again');
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open the drawer");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="No sale" onClose={onClose}>
      <p>Opens the cash drawer without a sale. A supervisor approves it and a slip prints.</p>
      <fieldset className="no-sale__reasons">
        <legend>Reason</legend>
        {NO_SALE_REASONS.map((r) => (
          <label key={r} className="no-sale__reason">
            <input
              type="radio"
              name={group}
              value={r}
              checked={reason === r}
              onChange={() => setReason(r)}
            />
            {NO_SALE_REASON_LABEL[r]}
          </label>
        ))}
      </fieldset>
      {isOther ? (
        <label className="no-sale__other">
          Describe the reason
          <input
            type="text"
            value={note}
            maxLength={NO_SALE_NOTE_MAX}
            autoComplete="off"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void confirm();
            }}
          />
        </label>
      ) : null}
      <p role="alert">{error}</p>
      <div className="no-sale__actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!ready || busy} onClick={() => void confirm()}>
          Open drawer
        </Button>
      </div>
    </Dialog>
  );
}
