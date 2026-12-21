import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { Table } from '../../components/Table';
import { businessLabel } from '../../lib/business';
import { useSupabase } from '../../lib/supabase';
import { formatTin } from '../../lib/validators';

interface BusinessRow {
  id: string;
  registered_name: string;
  trade_name: string | null;
  tin: string;
  vat_registered: boolean;
  created_at: string;
}
interface MembershipRow {
  business_id: string;
  role: string;
}
interface StoreRow {
  business_id: string;
}
interface HubRow {
  business_id: string;
  auth_user_id: string | null;
}

interface Overview {
  businesses: BusinessRow[];
  owners: Set<string>;
  storeCounts: Map<string, number>;
  /** null when the hubs table can't be read (not built yet). */
  hubCounts: Map<string, number> | null;
}

function count(rows: { business_id: string }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.business_id, (m.get(r.business_id) ?? 0) + 1);
  return m;
}

export function Businesses() {
  const supabase = useSupabase();
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'businesses'],
    queryFn: async (): Promise<Overview> => {
      const [biz, members, stores, hubs] = await Promise.all([
        supabase
          .from('businesses')
          .select('id, registered_name, trade_name, tin, vat_registered, created_at'),
        supabase.from('memberships').select('business_id, user_id, role'),
        supabase.from('stores').select('id, business_id, name, active'),
        supabase.from('hubs').select('store_id, business_id, last_seen_at, auth_user_id'),
      ]);
      if (biz.error) throw new Error(biz.error.message);
      if (members.error) throw new Error(members.error.message);
      if (stores.error) throw new Error(stores.error.message);
      return {
        businesses: (biz.data ?? []) as BusinessRow[],
        owners: new Set(
          ((members.data ?? []) as MembershipRow[])
            .filter((m) => m.role === 'owner')
            .map((m) => m.business_id),
        ),
        storeCounts: count((stores.data ?? []) as StoreRow[]),
        hubCounts: hubs.error
          ? null
          : count(((hubs.data ?? []) as HubRow[]).filter((h) => h.auth_user_id !== null)),
      };
    },
  });

  return (
    <>
      <PageHeader
        title="Businesses"
        actions={
          <Link className="btn btn-primary" to="/admin/businesses/new">
            Create business
          </Link>
        }
      />
      {isPending ? <p role="status">Loading…</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          Could not load businesses: {error.message}
        </p>
      ) : null}
      {data ? (
        <Table
          caption="Every business on pos-base"
          columns={['Business', 'TIN', 'Owner', 'Stores', 'Hubs']}
          isEmpty={data.businesses.length === 0}
          empty="No businesses yet. Create the first one."
        >
          {data.businesses.map((b) => {
            const stores = data.storeCounts.get(b.id) ?? 0;
            const hubs = data.hubCounts?.get(b.id) ?? 0;
            return (
              <tr key={b.id}>
                <td>{b.trade_name ? businessLabel(b) : b.registered_name}</td>
                <td>{formatTin(b.tin)}</td>
                <td>
                  {data.owners.has(b.id) ? (
                    'Owner invited'
                  ) : (
                    <>
                      <span>No owner yet</span> ·{' '}
                      <Link to={`/admin/businesses/${b.id}/invite`}>Invite owner</Link>
                    </>
                  )}
                </td>
                <td>{stores}</td>
                <td>{data.hubCounts ? `${hubs} of ${stores} stores have a hub` : '—'}</td>
              </tr>
            );
          })}
        </Table>
      ) : null}
    </>
  );
}
