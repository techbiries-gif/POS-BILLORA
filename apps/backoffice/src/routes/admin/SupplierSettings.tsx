import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { PageHeader } from '../../components/PageHeader';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { formatTin, tinSchema } from '../../lib/validators';
import { useToast } from '../business/useToast';
import { adminErrorMessage } from './AdminLayout';

interface SettingsRow {
  supplier_name: string;
  supplier_address: string;
  supplier_tin: string;
  accreditation_no: string;
  accreditation_issued_on: string | null;
  accreditation_valid_until: string | null;
}

const COLUMNS =
  'supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on, accreditation_valid_until';

const EMPTY: SettingsRow = {
  supplier_name: '',
  supplier_address: '',
  supplier_tin: '',
  accreditation_no: '',
  accreditation_issued_on: null,
  accreditation_valid_until: null,
};

export function SupplierSettings() {
  const supabase = useSupabase();
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'platform_settings'],
    queryFn: async (): Promise<SettingsRow> => {
      const res = await supabase
        .from('platform_settings')
        .select(COLUMNS)
        .eq('id', true)
        .maybeSingle();
      if (res.error) throw new Error(res.error.message);
      return (res.data as SettingsRow | null) ?? EMPTY;
    },
  });

  return (
    <>
      <PageHeader title="Supplier & accreditation" />
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load the supplier record: {error.message}
        </p>
      ) : null}
      {data ? <SupplierForm initial={data} /> : null}
    </>
  );
}

function SupplierForm({ initial }: { initial: SettingsRow }) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [name, setName] = useState(initial.supplier_name);
  const [address, setAddress] = useState(initial.supplier_address);
  const [tin, setTin] = useState(formatTin(initial.supplier_tin));
  const [accNo, setAccNo] = useState(initial.accreditation_no);
  const [issued, setIssued] = useState(initial.accreditation_issued_on ?? '');
  const [validUntil, setValidUntil] = useState(initial.accreditation_valid_until ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = 'Supplier name is required';
    if (!address.trim()) next.address = 'Supplier address is required';
    const tinResult = tinSchema.safeParse(tin);
    if (!tinResult.success) next.tin = tinResult.error.issues[0]?.message ?? 'Invalid TIN';
    if (!accNo.trim()) next.accNo = 'Accreditation number is required';
    if (!issued) next.issued = 'Date issued is required';
    if (issued && validUntil && validUntil < issued)
      next.validUntil = 'Valid-until date cannot be before the date issued';
    setErrors(next);
    if (!tinResult.success || Object.keys(next).length > 0) return;

    setBusy(true);
    const { error } = await supabase.from('platform_settings').upsert({
      id: true,
      supplier_name: name.trim(),
      supplier_address: address.trim(),
      supplier_tin: tinResult.data,
      accreditation_no: accNo.trim(),
      accreditation_issued_on: issued,
      accreditation_valid_until: validUntil || null,
    });
    setBusy(false);
    if (error) {
      setSaveError(adminErrorMessage(error.message));
      return;
    }
    show('Saved');
    await queryClient.invalidateQueries({ queryKey: ['admin', 'platform_settings'] });
  }

  return (
    <>
      <p>Printed in the footer of every receipt, for every business.</p>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Supplier name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Supplier address"
          value={address}
          error={errors.address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <Field
          label="Supplier TIN"
          inputMode="numeric"
          placeholder="000-000-000"
          hint="9 digits, dashes optional"
          value={tin}
          error={errors.tin}
          onChange={(e) => setTin(e.target.value)}
        />
        <Field
          label="Accreditation number"
          value={accNo}
          error={errors.accNo}
          onChange={(e) => setAccNo(e.target.value)}
        />
        <Field
          label="Date issued"
          type="date"
          value={issued}
          error={errors.issued}
          onChange={(e) => setIssued(e.target.value)}
        />
        <Field
          label="Valid until"
          type="date"
          hint="Optional. Leave empty if the accreditation has no end date."
          value={validUntil}
          error={errors.validUntil}
          onChange={(e) => setValidUntil(e.target.value)}
        />
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div>
          <Button type="submit" loading={busy}>
            Save supplier
          </Button>
        </div>
      </form>
      <Toast message={message} />
    </>
  );
}
