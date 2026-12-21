import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { PageHeader } from '../../components/PageHeader';
import { useSupabase } from '../../lib/supabase';
import { branchCodeSchema, tinSchema } from '../../lib/validators';
import { adminErrorMessage } from './AdminLayout';

export function CreateBusiness() {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [registeredName, setRegisteredName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [tin, setTin] = useState('');
  const [branchCode, setBranchCode] = useState('00000');
  const [address, setAddress] = useState('');
  const [vat, setVat] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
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

    setBusy(true);
    const { data, error } = await supabase.rpc('create_business', {
      p: {
        registeredName: name,
        tradeName: tradeName.trim() || null,
        tin: tinResult.data,
        headOfficeBranchCode: branchResult.data,
        registeredAddress: addr,
        vatRegistered: vat,
      },
    });
    setBusy(false);
    if (error) {
      setSaveError(adminErrorMessage(error.message));
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['admin', 'businesses'] });
    await queryClient.invalidateQueries({ queryKey: ['businesses'] });
    void navigate(`/admin/businesses/${String(data)}/invite`);
  }

  return (
    <>
      <PageHeader title="Create business" />
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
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
          hint="3 to 5 digits. Default 00000."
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
          <p className="field-hint">Decides whether receipts are issued as VAT receipts.</p>
        </div>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div>
          <Button type="submit" loading={busy}>
            Create business
          </Button>
        </div>
      </form>
    </>
  );
}
