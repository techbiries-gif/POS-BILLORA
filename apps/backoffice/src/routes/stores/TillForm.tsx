import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';
import {
  saveMessage,
  usePrinters,
  useStoresBusinessId,
  useTills,
  type PrinterRow,
  type TillRow,
} from './storesData';

export function TillForm() {
  const { storeId = '', tillId } = useParams();
  const businessId = useStoresBusinessId();
  const tills = useTills(businessId);
  const printers = usePrinters(businessId);
  const failure = tills.error ?? printers.error;
  const existing = tillId ? (tills.data?.find((t) => t.id === tillId) ?? null) : null;
  const ready = tills.data && printers.data;
  return (
    <div className="stack">
      <p>
        <Link to={`/stores/${storeId}`}>← Back to store</Link>
      </p>
      {failure ? (
        <p className="form-error" role="alert">
          Could not load: {failure.message}
        </p>
      ) : null}
      {!ready && !failure ? <p role="status">Loading…</p> : null}
      {ready && tillId && !existing ? <p>That till was not found.</p> : null}
      {ready && (!tillId || existing) ? (
        <TillFields
          key={existing?.id ?? 'new'}
          businessId={businessId}
          storeId={storeId}
          existing={existing}
          printers={(printers.data ?? []).filter((p) => p.store_id === storeId)}
        />
      ) : null}
    </div>
  );
}

function TillFields({
  businessId,
  storeId,
  existing,
  printers,
}: {
  businessId: string;
  storeId: string;
  existing: TillRow | null;
  printers: PrinterRow[];
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(existing?.name ?? '');
  const [min, setMin] = useState(existing?.min ?? '');
  const [serial, setSerial] = useState(existing?.machine_serial_no ?? '');
  const [ptuNo, setPtuNo] = useState(existing?.ptu_no ?? '');
  const [ptuDate, setPtuDate] = useState(existing?.ptu_issued_on ?? '');
  const [width, setWidth] = useState(String(existing?.invoice_serial_width ?? 10));
  const [printerId, setPrinterId] = useState(existing?.receipt_printer_id ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    const widthNo = Number(width);
    if (!name.trim()) next.name = 'Name is required';
    if (!min.trim()) next.min = 'MIN is required';
    if (!serial.trim()) next.serial = 'Machine serial no. is required';
    if (!ptuNo.trim()) next.ptuNo = 'PTU no. is required';
    if (!Number.isInteger(widthNo) || widthNo < 6)
      next.width = 'Invoice number width must be 6 or more';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const payload = {
      name: name.trim(),
      min: min.trim(),
      machine_serial_no: serial.trim(),
      ptu_no: ptuNo.trim(),
      ptu_issued_on: ptuDate || null,
      invoice_serial_width: widthNo,
      receipt_printer_id: printerId || null,
    };
    setBusy(true);
    const res = existing
      ? await supabase.from('tills').update(payload).eq('id', existing.id)
      : await supabase
          .from('tills')
          .insert({ business_id: businessId, store_id: storeId, ...payload });
    setBusy(false);
    if (res.error) return setSaveError(saveMessage(res.error, 'MIN already registered'));
    await queryClient.invalidateQueries({ queryKey: ['stores', 'tills', businessId] });
    navigate(`/stores/${storeId}`);
  }

  return (
    <section className="card" aria-labelledby="till-form">
      <h2 id="till-form">{existing ? `Edit ${existing.name}` : 'New till'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="MIN"
          hint="Machine identification number from the BIR"
          value={min}
          error={errors.min}
          onChange={(e) => setMin(e.target.value)}
        />
        <Field
          label="Machine serial no."
          value={serial}
          error={errors.serial}
          onChange={(e) => setSerial(e.target.value)}
        />
        <Field
          label="PTU no."
          value={ptuNo}
          error={errors.ptuNo}
          onChange={(e) => setPtuNo(e.target.value)}
        />
        <Field
          label="PTU date issued"
          type="date"
          value={ptuDate}
          onChange={(e) => setPtuDate(e.target.value)}
        />
        <Field
          label="Invoice number width"
          inputMode="numeric"
          hint="Digits in the invoice number, at least 6"
          value={width}
          error={errors.width}
          onChange={(e) => setWidth(e.target.value)}
        />
        <div className="field">
          <label htmlFor="till-printer">Receipt printer</label>
          <select
            id="till-printer"
            value={printerId}
            onChange={(e) => setPrinterId(e.target.value)}
          >
            <option value="">None</option>
            {printers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save till
          </Button>
          <Link className="btn btn-quiet" to={`/stores/${storeId}`}>
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
