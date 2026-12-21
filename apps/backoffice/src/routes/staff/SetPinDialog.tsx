import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';

const PIN_RE = /^\d{4,6}$/;
const GENERIC = "Couldn't set the PIN. Try again.";
const INVALID = 'A PIN is 4 to 6 digits.';

const MESSAGES: Record<string, string> = {
  pin_invalid: INVALID,
  pin_weak: "Choose a PIN that isn't a simple pattern like 1234 or 1111.",
  forbidden: 'Only the owner or an admin can set PINs.',
};

/** Reads the error code from a non-2xx Edge Function response; never throws. */
async function messageFor(error: unknown): Promise<string> {
  try {
    const context = (error as { context?: unknown } | null)?.context;
    if (context instanceof Response) {
      const body = (await context.json()) as { error?: unknown };
      if (typeof body.error === 'string') return MESSAGES[body.error] ?? GENERIC;
    }
  } catch {
    /* fall through to the generic message */
  }
  return GENERIC;
}

interface SetPinDialogProps {
  staffId: string;
  staffName: string;
  onClose: () => void;
  onDone: () => void;
}

/** Modal PIN entry. The PIN goes straight to the function; the browser never hashes it. */
export function SetPinDialog({ staffId, staffName, onClose, onDone }: SetPinDialogProps) {
  const supabase = useSupabase();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('input')?.focus();
    return () => previous?.focus?.();
  }, []);

  function close() {
    setPin('');
    setConfirm('');
    onClose();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'input:not(:disabled), button:not(:disabled)',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!PIN_RE.test(pin)) return setError(INVALID);
    if (pin !== confirm) return setError("The PINs don't match.");
    setBusy(true);
    let failure: string | null = null;
    try {
      const res = await supabase.functions.invoke('set-staff-pin', { body: { staffId, pin } });
      if (res.error) failure = await messageFor(res.error);
    } catch {
      failure = GENERIC;
    }
    setBusy(false);
    if (failure) return setError(failure);
    setPin('');
    setConfirm('');
    onDone();
  }

  return (
    <div className="dialog-backdrop">
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId}>Set PIN for {staffName}</h2>
        <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
          <Field
            label="New PIN"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            hint="4 to 6 digits"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
          />
          <Field
            label="Confirm PIN"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="dialog-actions">
            <Button variant="quiet" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Set PIN
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
