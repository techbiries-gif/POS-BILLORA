import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';
import { branchCodeSchema } from '../../lib/validators';
import { HubPanel } from './HubPanel';
import { StoreDevices } from './StoreDevices';
import {
  saveMessage,
  useHubs,
  usePrinters,
  useStores,
  useStoresBusinessId,
  useTills,
  type StoreRow,
} from './storesData';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function StoreForm() {
  const { storeId } = useParams();
  const businessId = useStoresBusinessId();
  const stores = useStores(businessId);
  const printers = usePrinters(businessId);
  const tills = useTills(businessId);
  const hubs = useHubs(businessId);
  const failure = stores.error ?? printers.error ?? tills.error ?? hubs.error;
  const existing = storeId ? (stores.data?.find((s) => s.id === storeId) ?? null) : null;
  const ready = stores.data && printers.data && tills.data && hubs.data;

  return (
    <div className="stack">
      <p>
        <Link to="/stores">← All stores</Link>
      </p>
      {failure ? (
        <p className="form-error" role="alert">
          Could not load: {failure.message}
        </p>
      ) : null}
      {!ready && !failure ? <p role="status">Loading…</p> : null}
      {ready && storeId && !existing ? <p>That store was not found.</p> : null}
      {ready && (!storeId || existing) ? (
        <>
          <StoreFields key={existing?.id ?? 'new'} businessId={businessId} existing={existing} />
          {existing ? (
            <>
              <HubPanel store={existing} hubs={hubs.data} businessId={businessId} />
              <StoreDevices
                store={existing}
                printers={printers.data.filter((p) => p.store_id === existing.id)}
                tills={tills.data.filter((t) => t.store_id === existing.id)}
                hubs={hubs.data}
                businessId={businessId}
              />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function StoreFields({ businessId, existing }: { businessId: string; existing: StoreRow | null }) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(existing?.name ?? '');
  const [address, setAddress] = useState(existing?.address ?? '');
  const [branchCode, setBranchCode] = useState(existing?.branch_code ?? '');
  const [cutoff, setCutoff] = useState((existing?.business_day_cutoff ?? '05:00').slice(0, 5));
  const [footer, setFooter] = useState((existing?.receipt_footer_lines ?? []).join('\n'));
  const [active, setActive] = useState(existing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    const code = branchCodeSchema.safeParse(branchCode);
    if (!name.trim()) next.name = 'Name is required';
    if (!address.trim()) next.address = 'Address is required';
    if (!code.success) next.branchCode = 'Branch code must be 3 to 5 digits';
    if (!TIME_RE.test(cutoff)) next.cutoff = 'Enter a time like 05:00';
    setErrors(next);
    if (Object.keys(next).length > 0 || !code.success) return;

    const payload = {
      name: name.trim(),
      address: address.trim(),
      branch_code: code.data,
      business_day_cutoff: cutoff,
      receipt_footer_lines: footer
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      active,
    };
    setBusy(true);
    const res = existing
      ? await supabase.from('stores').update(payload).eq('id', existing.id)
      : await supabase.from('stores').insert({ business_id: businessId, ...payload });
    setBusy(false);
    if (res.error) return setSaveError(saveMessage(res.error, 'Branch code already used'));
    await queryClient.invalidateQueries({ queryKey: ['stores', 'stores', businessId] });
    navigate('/stores');
  }

  return (
    <section className="card" aria-labelledby="store-form">
      <h2 id="store-form">{existing ? `Edit ${existing.name}` : 'New store'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Address"
          value={address}
          error={errors.address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <Field
          label="Branch code"
          hint="3 to 5 digits, unique in this business"
          inputMode="numeric"
          value={branchCode}
          error={errors.branchCode}
          onChange={(e) => setBranchCode(e.target.value)}
        />
        <Field
          label="Business-day cut-off"
          type="time"
          hint="Sales before this time belong to the previous business day"
          value={cutoff}
          error={errors.cutoff}
          onChange={(e) => setCutoff(e.target.value)}
        />
        <div className="field">
          <label htmlFor="store-footer">Receipt footer lines</label>
          <textarea
            id="store-footer"
            rows={4}
            value={footer}
            aria-describedby="store-footer-hint"
            onChange={(e) => setFooter(e.target.value)}
          />
          <p id="store-footer-hint" className="field-hint">
            One line per row, printed at the bottom of every receipt
          </p>
        </div>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active
        </label>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save store
          </Button>
          <Link className="btn btn-quiet" to="/stores">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
