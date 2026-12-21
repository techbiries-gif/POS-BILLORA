import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { PageHeader } from '../../components/PageHeader';
import { businessLabel, type BusinessSummary } from '../../lib/business';
import { useSupabase } from '../../lib/supabase';
import { adminErrorMessage } from './AdminLayout';

const emailSchema = z.string().trim().email('Enter a valid email address');
const replySchema = z.object({ status: z.enum(['invited', 'already_registered']) });

export function InviteOwner() {
  const { businessId = '' } = useParams();
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const business = useQuery({
    queryKey: ['admin', 'business', businessId],
    queryFn: async (): Promise<BusinessSummary> => {
      const res = await supabase
        .from('businesses')
        .select('id, registered_name, trade_name')
        .eq('id', businessId)
        .single();
      if (res.error) throw new Error(res.error.message);
      return res.data as BusinessSummary;
    },
  });
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFailure(null);
    setSent(null);
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Enter a valid email address');
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    const { data, error } = await supabase.functions.invoke('invite-owner', {
      body: { businessId, email: parsed.data },
    });
    setBusy(false);
    if (error) {
      setFailure(adminErrorMessage(error.message));
      return;
    }
    const reply = replySchema.safeParse(data);
    setSent(
      reply.success && reply.data.status === 'already_registered'
        ? `Invitation sent to ${parsed.data} (they already have an account, so they got a sign-in link)`
        : `Invitation sent to ${parsed.data}`,
    );
    setEmail('');
    await queryClient.invalidateQueries({ queryKey: ['admin', 'businesses'] });
  }

  return (
    <>
      <PageHeader title="Invite owner" />
      {business.isPending ? <p role="status">Loading…</p> : null}
      {business.error ? (
        <p className="form-error" role="alert">
          Could not load the business: {business.error.message}
        </p>
      ) : null}
      {business.data ? (
        <p>
          Business: <strong>{businessLabel(business.data)}</strong>
        </p>
      ) : null}
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Owner email"
          type="email"
          autoComplete="off"
          hint="They get an email to set a password and sign in."
          value={email}
          error={fieldError}
          onChange={(e) => setEmail(e.target.value)}
        />
        {failure ? (
          <p className="form-error" role="alert">
            {failure}
          </p>
        ) : null}
        {sent ? <p role="status">{sent}</p> : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Send invitation
          </Button>
          <Link to="/admin/businesses">Back to businesses</Link>
        </div>
      </form>
    </>
  );
}
