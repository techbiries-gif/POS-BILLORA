import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Modal } from './Modal';
import { formatWhen, type TillOverviewRow } from './storesData';

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-PH')} ${n === 1 ? one : many}`;

/** What the hub reports about a till, in words. Sales first (at the till), then records (in the cloud). */
export function retireCounts(o: TillOverviewRow | undefined): string[] {
  if (!o || !o.last_seen_at) return ['This till has not been seen by the hub.'];
  const seen = formatWhen(o.last_seen_at);
  const lines: string[] = [];
  if (o.unsent_sales !== null && o.unsent_sales > 0) {
    lines.push(
      `${plural(o.unsent_sales, 'sale', 'sales')} on this till ${o.unsent_sales === 1 ? 'has' : 'have'} not reached the hub yet (last seen ${seen}).`,
    );
  } else if (o.unsent_sales === null) {
    lines.push(`This till has not yet reported its unsent sales (last seen ${seen}).`);
  } else {
    lines.push(`No sales on this till are waiting to reach the hub (last seen ${seen}).`);
  }
  lines.push(
    o.waiting_records > 0
      ? `${plural(o.waiting_records, 'record is', 'records are')} not yet in the cloud.`
      : 'Everything this till recorded has reached the cloud.',
  );
  return lines;
}

/** Confirms "Remove till": shows what has not arrived yet and what happens next. */
export function RetireTillDialog({
  tillName,
  overview,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  tillName: string;
  overview: TillOverviewRow | undefined;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={`Remove ${tillName}?`} onClose={onClose}>
      <ul className="stack">
        {retireCounts(overview).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>
        The till will stop taking new sales. It can still be re-paired to send its sales. Once its
        shift is closed and everything it recorded has arrived, it retires by itself.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" data-autofocus onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy} onClick={onConfirm}>
          Remove till
        </Button>
      </div>
    </Modal>
  );
}

/** Owner only: closes a retiring till that never sent a record and was never paired. */
export function FinishRetireDialog({
  tillName,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  tillName: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={`Finish retiring ${tillName}?`} onClose={onClose}>
      <p>
        This till was never paired to a device and has not sent any records, so there is nothing
        left to wait for. It will be retired now. This is recorded in the till's history.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" data-autofocus onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy} onClick={onConfirm}>
          Finish retiring
        </Button>
      </div>
    </Modal>
  );
}

export const MIN_REASON = 10;

/** Support dialogs (platform admins): a required reason of at least 10 characters. */
export function ReasonDialog({
  title,
  warning,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  warning: string;
  confirmLabel: string;
  busy: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const trimmed = reason.trim();
  const tooShort = trimmed.length < MIN_REASON;

  return (
    <Modal title={title} onClose={onClose}>
      <p>{warning}</p>
      <div className="field">
        <label htmlFor={id}>Reason</label>
        <textarea
          id={id}
          rows={3}
          value={reason}
          aria-invalid={touched && tooShort ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {touched && tooShort ? (
          <p className="field-error" role="alert">
            Give a reason of at least {MIN_REASON} characters.
          </p>
        ) : null}
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          loading={busy}
          onClick={() => {
            setTouched(true);
            if (!tooShort) onConfirm(trimmed);
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
