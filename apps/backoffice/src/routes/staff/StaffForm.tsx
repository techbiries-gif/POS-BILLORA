import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';
import {
  ROLES,
  useStaffBusinessId,
  useStaffRows,
  useStoreRows,
  type StaffRole,
  type StaffRow,
  type StoreRow,
} from './staffData';

export function StaffForm() {
  const { staffId } = useParams();
  const businessId = useStaffBusinessId();
  const staff = useStaffRows(businessId);
  const stores = useStoreRows(businessId);
  const failure = staff.error ?? stores.error;
  const existing = staffId ? (staff.data?.find((s) => s.id === staffId) ?? null) : null;
  const ready = staff.data && stores.data;

  return (
    <div className="stack">
      <p>
        <Link to="/staff">← All staff</Link>
      </p>
      {failure ? (
        <p className="form-error" role="alert">
          Could not load: {failure.message}
        </p>
      ) : null}
      {!ready && !failure ? <p role="status">Loading…</p> : null}
      {ready && staffId && !existing ? <p>That staff member was not found.</p> : null}
      {ready && (!staffId || existing) ? (
        <StaffFields
          key={existing?.id ?? 'new'}
          businessId={businessId}
          existing={existing}
          stores={stores.data ?? []}
        />
      ) : null}
    </div>
  );
}

function StaffFields({
  businessId,
  existing,
  stores,
}: {
  businessId: string;
  existing: StaffRow | null;
  stores: StoreRow[];
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [employeeNo, setEmployeeNo] = useState(existing?.employee_no ?? '');
  const [name, setName] = useState(existing?.name ?? '');
  const [role, setRole] = useState<StaffRole>(existing?.role ?? 'cashier');
  const [allStores, setAllStores] = useState((existing?.store_ids ?? []).length === 0);
  const [storeIds, setStoreIds] = useState<string[]>(existing?.store_ids ?? []);
  const [active, setActive] = useState(existing?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggleStore(id: string, on: boolean) {
    setStoreIds((cur) => (on ? [...cur, id] : cur.filter((s) => s !== id)));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!employeeNo.trim()) next.employeeNo = 'Employee no. is required';
    if (!name.trim()) next.name = 'Name is required';
    if (!allStores && storeIds.length === 0) next.stores = 'Pick at least one store, or all stores';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const payload = {
      employee_no: employeeNo.trim(),
      name: name.trim(),
      role,
      store_ids: allStores ? [] : storeIds,
      active,
    };
    setBusy(true);
    const res = existing
      ? await supabase.from('staff').update(payload).eq('id', existing.id)
      : await supabase.from('staff').insert({ business_id: businessId, ...payload });
    setBusy(false);
    if (res.error) {
      const m = res.error.message;
      setSaveError(
        res.error.code === '23505' || /duplicate key|unique/i.test(m)
          ? 'Employee no. already used'
          : /row-level security|permission denied/i.test(m)
            ? 'Only owners and admins can change staff.'
            : m,
      );
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['staff', businessId] });
    navigate('/staff');
  }

  return (
    <section className="card" aria-labelledby="staff-form">
      <h2 id="staff-form">{existing ? `Edit ${existing.name}` : 'New staff member'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Employee no."
          value={employeeNo}
          error={errors.employeeNo}
          onChange={(e) => setEmployeeNo(e.target.value)}
        />
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="field">
          <label htmlFor="staff-role">Role</label>
          <select
            id="staff-role"
            value={role}
            onChange={(e) => setRole(e.target.value as StaffRole)}
          >
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="price-grid">
          <legend>Stores</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={allStores}
              onChange={(e) => setAllStores(e.target.checked)}
            />
            All stores
          </label>
          {allStores
            ? null
            : stores.map((s) => (
                <label key={s.id} className="check">
                  <input
                    type="checkbox"
                    checked={storeIds.includes(s.id)}
                    onChange={(e) => toggleStore(s.id, e.target.checked)}
                  />
                  {s.name}
                </label>
              ))}
          {errors.stores ? (
            <p className="field-error" role="alert">
              {errors.stores}
            </p>
          ) : null}
        </fieldset>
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
            Save staff member
          </Button>
          <Link className="btn btn-quiet" to="/staff">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
