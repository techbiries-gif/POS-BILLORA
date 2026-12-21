import { useId, useState } from 'react';
import type { UserId } from '../core';
import { useCart } from '../sale/cartStore';
import { OTHER_REASON_ID, voidCartLine, type VoidLineDeps } from '../sale/voidLine';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Money } from '../ui/Money';
import './voidLine.css';

export interface VoidLineDialogProps {
  lineId: string;
  actorId: UserId;
  onClose: () => void;
  /** Tests only. */
  deps?: VoidLineDeps;
}

export function VoidLineDialog({
  lineId,
  actorId,
  onClose,
  deps,
}: VoidLineDialogProps): React.ReactElement {
  const view = useCart();
  const group = useId();
  const [reasonId, setReasonId] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const line = view?.quote.lines.find((l) => l.lineId === lineId);
  const reasons = (view?.master.voidReasons ?? []).filter(
    (r) => r.kind === 'line-void' && r.active,
  );
  const isOther = reasonId === OTHER_REASON_ID;
  const ready = reasonId !== '' && (!isOther || text.trim() !== '');

  const confirm = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await voidCartLine(
        { lineId, reasonId, ...(isOther ? { reasonText: text } : {}), actorId },
        deps,
      );
      if (res === 'voided') onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't void the line");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Void line" onClose={onClose}>
      {line === undefined ? (
        <p>That line is no longer on the bill.</p>
      ) : (
        <p className="void-line__item">
          <strong>{line.name}</strong> × {line.qty} — <Money value={line.gross} />
        </p>
      )}
      <fieldset className="void-line__reasons">
        <legend>Reason</legend>
        {[
          ...reasons.map((r) => ({ id: r.id, label: r.label })),
          { id: OTHER_REASON_ID, label: 'Other' },
        ].map((r) => (
          <label key={r.id} className="void-line__reason">
            <input
              type="radio"
              name={group}
              value={r.id}
              checked={reasonId === r.id}
              onChange={() => setReasonId(r.id)}
            />
            {r.label}
          </label>
        ))}
      </fieldset>
      {isOther ? (
        <label className="void-line__other">
          Describe the reason
          <input
            type="text"
            value={text}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void confirm();
            }}
          />
        </label>
      ) : null}
      <p role="alert">{error}</p>
      <div className="void-line__actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          disabled={!ready || busy || line === undefined}
          onClick={() => void confirm()}
        >
          Confirm void
        </Button>
      </div>
    </Dialog>
  );
}
