import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Table } from '../../components/Table';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { useToast } from '../business/useToast';
import { MENU_COLUMNS, useBusinessRows, useMenuBusinessId, writeRow } from './menuData';

interface TenderRow {
  id: string;
  code: string;
  name: string;
  kind: string;
  opens_drawer: boolean;
  allows_change: boolean;
  requires_reference: boolean;
  active: boolean;
}

interface ReasonRow {
  id: string;
  code: string;
  label: string;
  kind: string;
  active: boolean;
}

const TENDER_KINDS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'ewallet', label: 'E-wallet' },
  { value: 'other', label: 'Other' },
];

const REASON_KINDS = [
  { value: 'line-void', label: 'Line void' },
  { value: 'invoice-void', label: 'Invoice void' },
  { value: 'refund', label: 'Refund' },
];

export function TendersAndReasons() {
  const businessId = useMenuBusinessId();
  return (
    <div className="stack">
      <TenderSection businessId={businessId} />
      <ReasonSection businessId={businessId} />
    </div>
  );
}

function Kind({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function TenderSection({ businessId }: { businessId: string }) {
  const { data, isPending, error } = useBusinessRows<TenderRow>(
    'tender_types',
    businessId,
    MENU_COLUMNS.tender_types,
    'code',
  );
  const [editing, setEditing] = useState<TenderRow | null>(null);
  const rows = data ?? [];
  const yes = (b: boolean) => (b ? 'Yes' : '');
  return (
    <>
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load tenders: {error.message}
        </p>
      ) : null}
      {data ? (
        <Table
          caption="Tender types"
          columns={[
            'Code',
            'Name',
            'Type',
            'Opens drawer',
            'Gives change',
            'Needs ref.',
            'Status',
            '',
          ]}
          isEmpty={rows.length === 0}
          empty="No tender types yet."
        >
          {rows.map((t) => (
            <tr key={t.id}>
              <td>{t.code}</td>
              <td>{t.name}</td>
              <td>{t.kind}</td>
              <td>{yes(t.opens_drawer)}</td>
              <td>{yes(t.allows_change)}</td>
              <td>{yes(t.requires_reference)}</td>
              <td>{t.active ? 'Active' : 'Inactive'}</td>
              <td>
                <Button variant="quiet" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>
                  Edit
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      <TenderForm
        key={editing?.id ?? 'new'}
        businessId={businessId}
        editing={editing}
        onDone={() => setEditing(null)}
      />
    </>
  );
}

function TenderForm({
  businessId,
  editing,
  onDone,
}: {
  businessId: string;
  editing: TenderRow | null;
  onDone: () => void;
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [code, setCode] = useState(editing?.code ?? '');
  const [name, setName] = useState(editing?.name ?? '');
  const [kind, setKind] = useState(editing?.kind ?? 'cash');
  const [opensDrawer, setOpensDrawer] = useState(editing?.opens_drawer ?? false);
  const [allowsChange, setAllowsChange] = useState(editing?.allows_change ?? false);
  const [needsRef, setNeedsRef] = useState(editing?.requires_reference ?? false);
  const [active, setActive] = useState(editing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!code.trim()) next.code = 'Code is required';
    if (!name.trim()) next.name = 'Name is required';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    const failure = await writeRow(
      supabase,
      'tender_types',
      editing?.id ?? null,
      {
        code: code.trim(),
        name: name.trim(),
        kind,
        opens_drawer: opensDrawer,
        allows_change: allowsChange,
        requires_reference: needsRef,
        active,
      },
      businessId,
    );
    setBusy(false);
    if (failure) {
      setSaveError(failure);
      return;
    }
    show('Saved');
    if (editing) onDone();
    await queryClient.invalidateQueries({ queryKey: ['menu', 'tender_types', businessId] });
  }

  return (
    <section className="card" aria-labelledby="tender-form">
      <h2 id="tender-form">{editing ? `Edit ${editing.name}` : 'Add a tender type'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Tender code"
          value={code}
          error={errors.code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Field
          label="Tender name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Kind
          id="tender-kind"
          label="Tender kind"
          options={TENDER_KINDS}
          value={kind}
          onChange={setKind}
        />
        <Check label="Opens the cash drawer" checked={opensDrawer} onChange={setOpensDrawer} />
        <Check label="Gives change" checked={allowsChange} onChange={setAllowsChange} />
        <Check label="Requires reference" checked={needsRef} onChange={setNeedsRef} />
        <Check label="Active" checked={active} onChange={setActive} />
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save tender
          </Button>
          {editing ? (
            <Button variant="quiet" onClick={onDone}>
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
      <Toast message={message} />
    </section>
  );
}

function ReasonSection({ businessId }: { businessId: string }) {
  const { data, isPending, error } = useBusinessRows<ReasonRow>(
    'void_reasons',
    businessId,
    MENU_COLUMNS.void_reasons,
    'code',
  );
  const [editing, setEditing] = useState<ReasonRow | null>(null);
  const rows = data ?? [];
  return (
    <>
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load reasons: {error.message}
        </p>
      ) : null}
      {data ? (
        <Table
          caption="Void and refund reasons"
          columns={['Code', 'Reason', 'Used for', 'Status', '']}
          isEmpty={rows.length === 0}
          empty="No reasons yet."
        >
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.label}</td>
              <td>{REASON_KINDS.find((k) => k.value === r.kind)?.label ?? r.kind}</td>
              <td>{r.active ? 'Active' : 'Inactive'}</td>
              <td>
                <Button
                  variant="quiet"
                  aria-label={`Edit ${r.label}`}
                  onClick={() => setEditing(r)}
                >
                  Edit
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      <ReasonForm
        key={editing?.id ?? 'new'}
        businessId={businessId}
        editing={editing}
        onDone={() => setEditing(null)}
      />
    </>
  );
}

function ReasonForm({
  businessId,
  editing,
  onDone,
}: {
  businessId: string;
  editing: ReasonRow | null;
  onDone: () => void;
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [code, setCode] = useState(editing?.code ?? '');
  const [label, setLabel] = useState(editing?.label ?? '');
  const [kind, setKind] = useState(editing?.kind ?? 'line-void');
  const [active, setActive] = useState(editing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!code.trim()) next.code = 'Code is required';
    if (!label.trim()) next.label = 'Reason is required';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    const failure = await writeRow(
      supabase,
      'void_reasons',
      editing?.id ?? null,
      { code: code.trim(), label: label.trim(), kind, active },
      businessId,
    );
    setBusy(false);
    if (failure) {
      setSaveError(failure);
      return;
    }
    show('Saved');
    if (editing) onDone();
    await queryClient.invalidateQueries({ queryKey: ['menu', 'void_reasons', businessId] });
  }

  return (
    <section className="card" aria-labelledby="reason-form">
      <h2 id="reason-form">{editing ? `Edit ${editing.label}` : 'Add a void or refund reason'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Reason code"
          value={code}
          error={errors.code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Field
          label="Reason label"
          value={label}
          error={errors.label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <Kind
          id="reason-kind"
          label="Reason kind"
          options={REASON_KINDS}
          value={kind}
          onChange={setKind}
        />
        <Check label="Active" checked={active} onChange={setActive} />
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save reason
          </Button>
          {editing ? (
            <Button variant="quiet" onClick={onDone}>
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
      <Toast message={message} />
    </section>
  );
}
