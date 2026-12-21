import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { useSupabase } from '../lib/supabase';

function friendly(message: string): string {
  return /invalid login credentials/i.test(message) ? 'Email or password is incorrect' : message;
}

export function SignIn() {
  const supabase = useSupabase();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    const { error: err } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (err) {
      setError(friendly(err.message));
      return;
    }
    navigate('/', { replace: true });
  }

  async function onForgot() {
    setError(null);
    setNotice(null);
    if (!email) {
      setError('Enter your email first');
      return;
    }
    const { error: err } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/accept-invite`,
    });
    if (err) {
      setError(err.message);
      return;
    }
    setNotice('If that email has an account, a reset link is on its way.');
  }

  return (
    <main className="page-center">
      <h1>Sign in</h1>
      <form className="card" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="form-note" role="status">
            {notice}
          </p>
        ) : null}
        <Button type="submit" loading={busy}>
          Sign in
        </Button>
        <Button variant="quiet" onClick={() => void onForgot()}>
          Forgot password?
        </Button>
      </form>
    </main>
  );
}
