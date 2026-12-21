import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Table } from '../../components/Table';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { bpToPercent, percentToBp } from '../../lib/validators';
import { useToast } from '../business/useToast';
import {
  LEVELS,
  TAX_CLASSES,
  MENU_COLUMNS,
  useBusinessRows,
  useMenuBusinessId,
  writeRow,
  type SalesCategoryRow,
} from './menuData';

export const SERVICE_CHARGE_HELP =
  'Charged on the VAT-exclusive amount; never on the senior citizen/PWD share';
const MAX_SERVICE_CHARGE_BP = 2000;

export function SalesCategories() {
  const businessId = useMenuBusinessId();
  const { data, isPending, error } = useBusinessRows<SalesCategoryRow>(
    'sales_categories',
    businessId,
    MENU_COLUMNS.sales_categories,
    'sort_order',
  );
  const [editing, setEditing] = useState<SalesCategoryRow | null>(null);
  const rows = data ?? [];
  const nextSort = rows.reduce((max, r) => Math.max(max, r.sort_order), 0) + 1;

  return (
    <div className="stack">
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load sales categories: {error.message}
        </p>
      ) : null}
      {data ? (
        <Table
          caption="Sales categories"
          columns={['Name', 'Price level', 'Tax class', 'Service charge', 'Status', '']}
          isEmpty={rows.length === 0}
          empty="No sales categories yet."
        >
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td>{c.price_level}</td>
              <td>
                {TAX_CLASSES.find((t) => t.value === c.tax_class_override)?.label ?? 'Per item'}
              </td>
              <td>{bpToPercent(c.service_charge_bp)} %</td>
              <td>{c.active ? 'Active' : 'Inactive'}</td>
              <td>
                <Button variant="quiet" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                  Edit
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      <CategoryForm
        key={editing?.id ?? 'new'}
        businessId={businessId}
        editing={editing}
        nextSort={nextSort}
        onDone={() => setEditing(null)}
      />
    </div>
  );
}

function CategoryForm({
  businessId,
  editing,
  nextSort,
  onDone,
}: {
  businessId: string;
  editing: SalesCategoryRow | null;
  nextSort: number;
  onDone: () => void;
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [name, setName] = useState(editing?.name ?? '');
  const [level, setLevel] = useState(String(editing?.price_level ?? 1));
  const [override, setOverride] = useState(editing?.tax_class_override ?? '');
  const [charge, setCharge] = useState(bpToPercent(editing?.service_charge_bp ?? 0));
  const [active, setActive] = useState(editing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = 'Name is required';
    const chargeBp = percentToBp(charge);
    if (chargeBp === null) next.charge = 'Enter a percentage like 10 or 12.5';
    else if (chargeBp > MAX_SERVICE_CHARGE_BP) {
      next.charge = "Service charge can't be more than 20 %";
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || chargeBp === null) return;

    setBusy(true);
    const failure = await writeRow(
      supabase,
      'sales_categories',
      editing?.id ?? null,
      {
        name: name.trim(),
        price_level: Number(level),
        tax_class_override: override || null,
        service_charge_bp: chargeBp,
        sort_order: editing?.sort_order ?? nextSort,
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
    else {
      setName('');
      setCharge('0');
    }
    await queryClient.invalidateQueries({ queryKey: ['menu', 'sales_categories', businessId] });
  }

  return (
    <section className="card" aria-labelledby="cat-form">
      <h2 id="cat-form">{editing ? `Edit ${editing.name}` : 'Add a sales category'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="field">
          <label htmlFor="cat-level">Price level</label>
          <select id="cat-level" value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cat-tax">Tax class override</label>
          <select id="cat-tax" value={override} onChange={(e) => setOverride(e.target.value)}>
            <option value="">None (use each item&apos;s tax class)</option>
            {TAX_CLASSES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <Field
          label="Service charge %"
          inputMode="decimal"
          hint={SERVICE_CHARGE_HELP}
          value={charge}
          error={errors.charge}
          onChange={(e) => setCharge(e.target.value)}
        />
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
            Save category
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
