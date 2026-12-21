import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Database } from '@pos-base/cloud-contract';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Field } from '../../components/Field';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { branchCodeSchema, formatTin, tinSchema } from '../../lib/validators';
import { useToast } from './useToast';

interface BusinessRow {
  id: string;
  registered_name: string;
  trade_name: string | null;
  tin: string;
  head_office_branch_code: string;
  registered_address: string;
  vat_registered: boolean;
}

export type BusinessPayload = Database['public']['Tables']['businesses']['Update'];

export const COLUMNS =
  'id, registered_name, trade_name, tin, head_office_branch_code, registered_address, vat_registered';

export function BusinessSetup({ businessId }: { businessId: string }) {
  const supabase = useSupabase();
  const { data, isPending, error } = useQuery({
    queryKey: ['business', businessId],
    queryFn: async (): Promise<BusinessRow> => {
      const res = await supabase.from('businesses').select(COLUMNS).eq('id', businessId).single();
      if (res.error) throw new Error(res.error.message);
      return res.data as BusinessRow;
    },
  });

  return (
    <section className="card" aria-labelledby="business-heading">
      <h2 id="business-heading">Business &amp; BIR details</h2>
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load the business: {error.message}
        </p>
      ) : null}
      {data ? <BusinessForm key={data.id} business={data} /> : null}
    </section>
  );
}

function BusinessForm({ business }: { business: BusinessRow }) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [registeredName, setRegisteredName] = useState(business.registered_name);
  const [tradeName, setTradeName] = useState(business.trade_name ?? '');
  const [tin, setTin] = useState(formatTin(business.tin));
  const [branchCode, setBranchCode] = useState(business.head_office_branch_code);
  const [address, setAddress] = useState(business.registered_address);
  const [vat, setVat] = useState(business.vat_registered);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState<BusinessPayload | null>(null);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    const name = registeredName.trim();
    const addr = address.trim();
    if (!name) next.registeredName = 'Registered name is required';
    if (!addr) next.address = 'Registered address is required';
    const tinResult = tinSchema.safeParse(tin);
    if (!tinResult.success) next.tin = tinResult.error.issues[0]?.message ?? 'Invalid TIN';
    const branchResult = branchCodeSchema.safeParse(branchCode);
    if (!branchResult.success)
      next.branchCode = branchResult.error.issues[0]?.message ?? 'Invalid branch code';
    setErrors(next);
    if (!tinResult.success || !branchResult.success || Object.keys(next).length > 0) return;

    const payload = {
      registered_name: name,
      trade_name: tradeName.trim() || null,
      tin: tinResult.data,
      head_office_branch_code: branchResult.data,
      registered_address: addr,
      vat_registered: vat,
    };
    if (vat !== business.vat_registered) {
      setPending(payload);
      setConfirming(true);
      return;
    }
    void save(payload);
  }

  async function save(payload: BusinessPayload) {
    setConfirming(false);
    setBusy(true);
    const { error } = await supabase.from('businesses').update(payload).eq('id', business.id);
    setBusy(false);
    if (error) {
      setSaveError(error.message);
      return;
    }
    show('Saved');
    await queryClient.invalidateQueries({ queryKey: ['business', business.id] });
    await queryClient.invalidateQueries({ queryKey: ['businesses'] });
  }

  return (
    <>
      <form className="form-grid" onSubmit={onSubmit} noValidate>
        <Field
          label="Registered name"
          value={registeredName}
          error={errors.registeredName}
          onChange={(e) => setRegisteredName(e.target.value)}
        />
        <Field
          label="Trade name"
          hint="Optional. The name customers know."
          value={tradeName}
          onChange={(e) => setTradeName(e.target.value)}
        />
        <Field
          label="TIN"
          inputMode="numeric"
          placeholder="000-000-000"
          hint="9 digits, dashes optional"
          value={tin}
          error={errors.tin}
          onChange={(e) => setTin(e.target.value)}
        />
        <Field
          label="Head-office branch code"
          inputMode="numeric"
          hint="3 to 5 digits, for example 000"
          value={branchCode}
          error={errors.branchCode}
          onChange={(e) => setBranchCode(e.target.value)}
        />
        <Field
          label="Registered address"
          value={address}
          error={errors.address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={vat} onChange={(e) => setVat(e.target.checked)} />
            VAT registered
          </label>
          <p className="field-hint">Changing this changes how receipts are printed.</p>
        </div>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div>
          <Button type="submit" loading={busy}>
            Save business
          </Button>
        </div>
      </form>
      {confirming && pending ? (
        <ConfirmDialog
          title={vat ? 'Mark business as VAT registered?' : 'Mark business as not VAT registered?'}
          confirmLabel="Yes, change it"
          onCancel={() => setConfirming(false)}
          onConfirm={() => void save(pending)}
        >
          <p>
            {vat
              ? 'Receipts will change: they will be issued as VAT receipts with the VAT breakdown and your VAT registration details.'
              : 'Receipts will change: they will be issued as non-VAT receipts and the VAT breakdown will no longer be shown.'}{' '}
            Confirm with your BIR consultant before changing this on a live business.
          </p>
        </ConfirmDialog>
      ) : null}
      <Toast message={message} />
    </>
  );
}
