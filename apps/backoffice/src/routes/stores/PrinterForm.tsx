import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isPrivateHost } from '@pos-base/core';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';
import {
  PRIVATE_HOST_MESSAGE,
  saveMessage,
  usePrinters,
  useStoresBusinessId,
  type PrinterRow,
} from './storesData';

export const PRINTER_WIDTHS = [
  { value: 48, label: '80 mm paper (48 columns)' },
  { value: 42, label: '80 mm paper (42 columns)' },
] as const;

export function PrinterForm() {
  const { storeId = '', printerId } = useParams();
  const businessId = useStoresBusinessId();
  const printers = usePrinters(businessId);
  const existing = printerId ? (printers.data?.find((p) => p.id === printerId) ?? null) : null;
  return (
    <div className="stack">
      <p>
        <Link to={`/stores/${storeId}`}>← Back to store</Link>
      </p>
      {printers.error ? (
        <p className="form-error" role="alert">
          Could not load: {printers.error.message}
        </p>
      ) : null}
      {!printers.data && !printers.error ? <p role="status">Loading…</p> : null}
      {printers.data && printerId && !existing ? <p>That printer was not found.</p> : null}
      {printers.data && (!printerId || existing) ? (
        <PrinterFields
          key={existing?.id ?? 'new'}
          businessId={businessId}
          storeId={storeId}
          existing={existing}
        />
      ) : null}
    </div>
  );
}

function PrinterFields({
  businessId,
  storeId,
  existing,
}: {
  businessId: string;
  storeId: string;
  existing: PrinterRow | null;
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(existing?.name ?? '');
  const [host, setHost] = useState(existing?.host ?? '');
  const [port, setPort] = useState(String(existing?.port ?? 9100));
  const [width, setWidth] = useState<number>(existing?.width ?? 48);
  const [active, setActive] = useState(existing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    const hostValue = host.trim().toLowerCase();
    const portNo = Number(port);
    if (!name.trim()) next.name = 'Name is required';
    if (!isPrivateHost(hostValue)) next.host = PRIVATE_HOST_MESSAGE;
    if (!Number.isInteger(portNo) || portNo < 1 || portNo > 65535)
      next.port = 'Port must be between 1 and 65535';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const payload = { name: name.trim(), host: hostValue, port: portNo, width, active };
    setBusy(true);
    const res = existing
      ? await supabase.from('printers').update(payload).eq('id', existing.id)
      : await supabase
          .from('printers')
          .insert({ business_id: businessId, store_id: storeId, ...payload });
    setBusy(false);
    if (res.error) return setSaveError(saveMessage(res.error, 'Printer already exists'));
    await queryClient.invalidateQueries({ queryKey: ['stores', 'printers', businessId] });
    navigate(`/stores/${storeId}`);
  }

  return (
    <section className="card" aria-labelledby="printer-form">
      <h2 id="printer-form">{existing ? `Edit ${existing.name}` : 'New printer'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Printer address"
          value={host}
          error={errors.host}
          onChange={(e) => setHost(e.target.value)}
        />
        <Field
          label="Port"
          inputMode="numeric"
          value={port}
          error={errors.port}
          onChange={(e) => setPort(e.target.value)}
        />
        <div className="field">
          <label htmlFor="printer-width">Paper width</label>
          <select
            id="printer-width"
            value={width}
            onChange={(e) => setWidth(Number(e.target.value))}
          >
            {PRINTER_WIDTHS.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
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
            Save printer
          </Button>
          <Link className="btn btn-quiet" to={`/stores/${storeId}`}>
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
