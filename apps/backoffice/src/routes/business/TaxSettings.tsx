import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { bpToPercent, percentToBp } from '../../lib/validators';
import { useToast } from './useToast';

type Rounding = 'truncate' | 'half-up';

interface TaxRow {
  business_id: string;
  vat_rate_bp: number;
  sc_discount_bp: number;
  pwd_discount_bp: number;
  rounding: Rounding;
}

export const ROUNDING_HELP =
  "Matches the BIR consultant's handwritten example; confirm before going live";

export function TaxSettings({ businessId }: { businessId: string }) {
  const supabase = useSupabase();
  const { data, isPending, error } = useQuery({
    queryKey: ['tax_settings', businessId],
    queryFn: async (): Promise<TaxRow> => {
      const res = await supabase
        .from('tax_settings')
        .select('business_id, vat_rate_bp, sc_discount_bp, pwd_discount_bp, rounding')
        .eq('business_id', businessId)
        .single();
      if (res.error) throw new Error(res.error.message);
      return res.data as TaxRow;
    },
  });

  return (
    <section className="card" aria-labelledby="tax-heading">
      <h2 id="tax-heading">Tax settings</h2>
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load tax settings: {error.message}
        </p>
      ) : null}
      {data ? <TaxForm key={data.business_id} settings={data} /> : null}
    </section>
  );
}

function TaxForm({ settings }: { settings: TaxRow }) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [vat, setVat] = useState(bpToPercent(settings.vat_rate_bp));
  const [sc, setSc] = useState(bpToPercent(settings.sc_discount_bp));
  const [pwd, setPwd] = useState(bpToPercent(settings.pwd_discount_bp));
  const [rounding, setRounding] = useState<Rounding>(settings.rounding);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const msg = 'Enter a percentage from 0 to 100 with up to 2 decimals';
    const vatBp = percentToBp(vat);
    const scBp = percentToBp(sc);
    const pwdBp = percentToBp(pwd);
    const next: Record<string, string> = {};
    if (vatBp === null) next.vat = msg;
    if (scBp === null) next.sc = msg;
    if (pwdBp === null) next.pwd = msg;
    setErrors(next);
    if (vatBp === null || scBp === null || pwdBp === null) return;

    setBusy(true);
    const { error } = await supabase
      .from('tax_settings')
      .update({
        vat_rate_bp: vatBp,
        sc_discount_bp: scBp,
        pwd_discount_bp: pwdBp,
        rounding,
      })
      .eq('business_id', settings.business_id);
    setBusy(false);
    if (error) {
      setSaveError(error.message);
      return;
    }
    show('Saved');
    await queryClient.invalidateQueries({ queryKey: ['tax_settings', settings.business_id] });
  }

  return (
    <>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="VAT %"
          inputMode="decimal"
          value={vat}
          error={errors.vat}
          onChange={(e) => setVat(e.target.value)}
        />
        <Field
          label="Senior citizen discount %"
          inputMode="decimal"
          value={sc}
          error={errors.sc}
          onChange={(e) => setSc(e.target.value)}
        />
        <Field
          label="PWD discount %"
          inputMode="decimal"
          value={pwd}
          error={errors.pwd}
          onChange={(e) => setPwd(e.target.value)}
        />
        <div className="field">
          <label htmlFor="rounding">Rounding</label>
          <select
            id="rounding"
            value={rounding}
            aria-describedby="rounding-hint"
            onChange={(e) => setRounding(e.target.value as Rounding)}
          >
            <option value="truncate">Truncate (drop extra decimals)</option>
            <option value="half-up">Round half up</option>
          </select>
          <p id="rounding-hint" className="field-hint">
            {ROUNDING_HELP}
          </p>
        </div>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div>
          <Button type="submit" loading={busy}>
            Save tax settings
          </Button>
        </div>
      </form>
      <Toast message={message} />
    </>
  );
}
