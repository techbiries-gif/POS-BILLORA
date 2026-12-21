import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Table } from '../../components/Table';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { useToast } from '../business/useToast';
import {
  MENU_COLUMNS,
  useBusinessRows,
  useMenuBusinessId,
  writeRow,
  type DepartmentRow,
} from './menuData';

export function Departments() {
  const businessId = useMenuBusinessId();
  const { data, isPending, error } = useBusinessRows<DepartmentRow>(
    'departments',
    businessId,
    MENU_COLUMNS.departments,
    'code',
  );
  const [editing, setEditing] = useState<DepartmentRow | null>(null);
  const rows = data ?? [];

  return (
    <div className="stack">
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load departments: {error.message}
        </p>
      ) : null}
      {data ? (
        <Table
          caption="Departments"
          columns={['Code', 'Name', '']}
          isEmpty={rows.length === 0}
          empty="No departments yet."
        >
          {rows.map((d) => (
            <tr key={d.id}>
              <td>{d.code}</td>
              <td>{d.name}</td>
              <td>
                <Button variant="quiet" aria-label={`Edit ${d.name}`} onClick={() => setEditing(d)}>
                  Edit
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      <DepartmentForm
        key={editing?.id ?? 'new'}
        businessId={businessId}
        editing={editing}
        onDone={() => setEditing(null)}
      />
    </div>
  );
}

function DepartmentForm({
  businessId,
  editing,
  onDone,
}: {
  businessId: string;
  editing: DepartmentRow | null;
  onDone: () => void;
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const { message, show } = useToast();
  const [code, setCode] = useState(editing?.code ?? '');
  const [name, setName] = useState(editing?.name ?? '');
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
      'departments',
      editing?.id ?? null,
      { code: code.trim(), name: name.trim() },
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
      setCode('');
      setName('');
    }
    await queryClient.invalidateQueries({ queryKey: ['menu', 'departments', businessId] });
  }

  return (
    <section className="card" aria-labelledby="dept-form">
      <h2 id="dept-form">{editing ? `Edit ${editing.name}` : 'Add a department'}</h2>
      <form className="form-grid" onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label="Code"
          value={code}
          error={errors.code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Field
          label="Name"
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save department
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
