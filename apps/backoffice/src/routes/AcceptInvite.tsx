import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { useSession } from '../lib/auth';
import { useSupabase } from '../lib/supabase';

const MIN_LENGTH = 8;

/**
 * Landing page for invite and password-reset links. supabase-js reads the
 * session from the URL on load; we just wait for it, then set the password.
 */
export function AcceptInvite() {
  const supabase = useSupabase();
  const navigate = useNavigate();
  const { session, loading } = useSession();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_LENGTH) {
      setError(`Password must be at least ${MIN_LENGTH} characters`);
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    navigate('/', { replace: true });
  }

  if (loading) {
    return (
      <main className="page-center">
        <p role="status">Checking your invite…</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="page-center">
        <h1>Set your password</h1>
        <p className="form-error" role="alert">
          This invite link is invalid or has expired. Ask for a new invite.
        </p>
      </main>
    );
  }

  return (
    <main className="page-center">
      <h1>Set your password</h1>
      <form className="card" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          hint={`At least ${MIN_LENGTH} characters`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" loading={busy}>
          Set password
        </Button>
      </form>
    </main>
  );
}
