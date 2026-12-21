import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useSupabase } from '../lib/supabase';
import { Button } from './Button';

export function SignOutButton() {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      await supabase.auth.signOut();
    } finally {
      queryClient.clear();
      setBusy(false);
      navigate('/sign-in', { replace: true });
    }
  }

  return (
    <Button variant="quiet" loading={busy} onClick={() => void signOut()}>
      Sign out
    </Button>
  );
}
