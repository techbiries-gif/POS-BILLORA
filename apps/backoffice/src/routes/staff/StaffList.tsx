import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Table } from '../../components/Table';
import { Toast } from '../../components/Toast';
import { useToast } from '../business/useToast';
import { SetPinDialog } from './SetPinDialog';
import {
  roleLabel,
  useStaffBusinessId,
  useStaffRows,
  useStoreRows,
  type StaffRow,
} from './staffData';

export function StaffList() {
  const businessId = useStaffBusinessId();
  const queryClient = useQueryClient();
  const staff = useStaffRows(businessId);
  const stores = useStoreRows(businessId);
  const { message, show } = useToast();
  const [pinFor, setPinFor] = useState<StaffRow | null>(null);
  const storeName = useMemo(
    () => new Map((stores.data ?? []).map((s) => [s.id, s.name])),
    [stores.data],
  );
  const rows = staff.data ?? [];

  return (
    <div className="stack">
      <div className="form-actions">
        <Link className="btn btn-primary" to="/staff/new">
          New staff member
        </Link>
      </div>
      {staff.isPending ? <p role="status">Loading…</p> : null}
      {staff.error ? (
        <p className="form-error" role="alert">
          Could not load staff: {staff.error.message}
        </p>
      ) : null}
      {staff.data ? (
        <Table
          caption="Staff"
          columns={['Employee no.', 'Name', 'Role', 'Stores', 'Status', 'PIN', '']}
          isEmpty={rows.length === 0}
          empty="No staff yet."
        >
          {rows.map((s) => (
            <tr key={s.id}>
              <td>{s.employee_no}</td>
              <td>{s.name}</td>
              <td>{roleLabel(s.role)}</td>
              <td>
                {s.store_ids.length === 0
                  ? 'All stores'
                  : s.store_ids.map((id) => storeName.get(id) ?? 'Unknown store').join(', ')}
              </td>
              <td>{s.active ? 'Active' : 'Inactive'}</td>
              <td>{s.has_pin ? 'PIN set' : 'No PIN'}</td>
              <td>
                <Link className="btn btn-quiet" to={`/staff/${s.id}`} aria-label={`Edit ${s.name}`}>
                  Edit
                </Link>{' '}
                <Button
                  variant="quiet"
                  aria-label={`Set PIN for ${s.name}`}
                  onClick={() => setPinFor(s)}
                >
                  Set PIN
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : null}
      {pinFor ? (
        <SetPinDialog
          staffId={pinFor.id}
          staffName={pinFor.name}
          onClose={() => setPinFor(null)}
          onDone={() => {
            show(`PIN set for ${pinFor.name}`);
            setPinFor(null);
            void queryClient.invalidateQueries({ queryKey: ['staff', businessId] });
          }}
        />
      ) : null}
      <Toast message={message} />
    </div>
  );
}
