import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Table } from '../../components/Table';
import { pesos, toCentavos } from '../../lib/format';
import { useSupabase } from '../../lib/supabase';
import { SalesFilters, type Filters } from './SalesFilters';
import { defaultRange, useSalesBusinessId, useStoreOptions, useToday } from './salesData';

interface DailyRow {
  store_id: string;
  business_date: string;
  gross_sales: number;
  sc_discount: number;
  pwd_discount: number;
  service_charge: number;
  void_amount: number;
  refund_amount: number;
  net_sales: number;
  vatable_sales: number;
  vat_amount: number;
  vat_exempt_sales: number;
  zero_rated_sales: number;
  till_count: number;
  z_count: number;
  continuity_warnings: number;
  training_event_count: number;
}

const COLUMNS = [
  'Date',
  'Store',
  'Gross',
  'VATable',
  'VAT',
  'VAT-exempt',
  'Zero-rated',
  'SC',
  'PWD',
  'Service charge',
  'Voids',
  'Refunds',
  'Net',
  'Z / tills',
  'Notes',
];

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function Money({ v }: { v: unknown }) {
  return <td className="num num-cell">{pesos(v)}</td>;
}

export function DailySales() {
  const businessId = useSalesBusinessId();
  const supabase = useSupabase();
  const today = useToday();
  const [filters, setFilters] = useState<Filters>(() => ({ storeId: '', ...defaultRange(today) }));
  const stores = useStoreOptions(businessId);
  const storeName = useMemo(
    () => new Map((stores.data ?? []).map((s) => [s.id, s.name])),
    [stores.data],
  );
  const sales = useQuery({
    queryKey: ['sales', 'daily', businessId, filters],
    queryFn: async (): Promise<DailyRow[]> => {
      let q = supabase
        .from('daily_sales')
        .select('*')
        .eq('business_id', businessId)
        .gte('business_date', filters.from)
        .lte('business_date', filters.to);
      if (filters.storeId) q = q.eq('store_id', filters.storeId);
      const res = await q.order('business_date', { ascending: false });
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as DailyRow[];
    },
  });
  const rows = sales.data ?? [];

  return (
    <div className="stack">
      <SalesFilters filters={filters} onChange={setFilters} stores={stores.data ?? []} />
      {sales.isPending ? <p role="status">Loading…</p> : null}
      {sales.error ? (
        <p className="form-error" role="alert">
          Could not load sales: {sales.error.message}
        </p>
      ) : null}
      {sales.data ? (
        <div className="table-scroll">
          <Table
            caption="Daily sales (training events are counted, never added to these totals)"
            columns={COLUMNS}
            isEmpty={rows.length === 0}
            empty="No sales in this date range."
          >
            {rows.map((r) => {
              const missing = toCentavos(r.till_count) - toCentavos(r.z_count);
              const training = toCentavos(r.training_event_count);
              return (
                <tr key={`${r.store_id}-${r.business_date}`}>
                  <td>{r.business_date}</td>
                  <td>{storeName.get(r.store_id) ?? 'Unknown store'}</td>
                  <Money v={r.gross_sales} />
                  <Money v={r.vatable_sales} />
                  <Money v={r.vat_amount} />
                  <Money v={r.vat_exempt_sales} />
                  <Money v={r.zero_rated_sales} />
                  <Money v={r.sc_discount} />
                  <Money v={r.pwd_discount} />
                  <Money v={r.service_charge} />
                  <Money v={r.void_amount} />
                  <Money v={r.refund_amount} />
                  <Money v={r.net_sales} />
                  <td className="num num-cell">
                    {toCentavos(r.z_count)} / {toCentavos(r.till_count)}
                  </td>
                  <td>
                    <div className="badges">
                      {missing > 0 ? (
                        <span className="badge badge-warn">
                          {`Z reading missing for ${String(missing)} ${plural(missing, 'till', 'tills')}`}
                        </span>
                      ) : null}
                      {toCentavos(r.continuity_warnings) > 0 ? (
                        <span className="badge badge-warn">GT continuity</span>
                      ) : null}
                      {training > 0 ? (
                        <span className="badge">
                          {`${String(training)} training ${plural(training, 'event', 'events')}`}
                        </span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </Table>
        </div>
      ) : null}
    </div>
  );
}
