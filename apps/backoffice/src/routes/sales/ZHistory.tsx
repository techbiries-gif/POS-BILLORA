import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Table } from '../../components/Table';
import { pesos } from '../../lib/format';
import { useSupabase } from '../../lib/supabase';
import { downloadText, fetchJournalEvents, journalCsv, journalText } from './exportJournal';
import { SalesFilters, SelectField, type Filters } from './SalesFilters';
import {
  defaultRange,
  useSalesBusinessId,
  useStoreOptions,
  useTillOptions,
  useToday,
} from './salesData';

interface ZRow {
  event_id: string;
  store_id: string;
  till_id: string;
  business_date: string;
  z_counter: number;
  gt_reset_counter: number;
  first_invoice: string | null;
  last_invoice: string | null;
  net_sales: number;
  old_grand_total: number;
  new_grand_total: number;
  continuity_ok: boolean;
}

interface GapRow {
  till_id: string;
  gap_from: number;
  gap_to: number;
}

export function ZHistory() {
  const businessId = useSalesBusinessId();
  const supabase = useSupabase();
  const today = useToday();
  const [filters, setFilters] = useState<Filters>(() => ({ storeId: '', ...defaultRange(today) }));
  const [tillId, setTillId] = useState('');
  const stores = useStoreOptions(businessId);
  const tills = useTillOptions(businessId);
  const tillName = useMemo(
    () => new Map((tills.data ?? []).map((t) => [t.id, t.name])),
    [tills.data],
  );
  const visibleTills = (tills.data ?? []).filter(
    (t) => !filters.storeId || t.store_id === filters.storeId,
  );

  const readings = useQuery({
    queryKey: ['sales', 'z', businessId, filters],
    queryFn: async (): Promise<ZRow[]> => {
      let q = supabase
        .from('z_readings')
        .select('*')
        .eq('business_id', businessId)
        .gte('business_date', filters.from)
        .lte('business_date', filters.to);
      if (filters.storeId) q = q.eq('store_id', filters.storeId);
      const res = await q.order('business_date', { ascending: false });
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as ZRow[];
    },
  });
  const gaps = useQuery({
    queryKey: ['sales', 'gaps', businessId, filters.storeId],
    queryFn: async (): Promise<GapRow[]> => {
      let q = supabase.from('journal_gaps').select('*').eq('business_id', businessId);
      if (filters.storeId) q = q.eq('store_id', filters.storeId);
      const res = await q;
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as GapRow[];
    },
  });
  const rows = readings.data ?? [];
  const gapList = gaps.data ?? [];

  return (
    <div className="stack">
      <SalesFilters filters={filters} onChange={setFilters} stores={stores.data ?? []} />
      {gapList.length > 0 ? (
        <ul className="gap-list" aria-label="Journal gaps">
          {gapList.map((g) => (
            <li key={`${g.till_id}-${String(g.gap_from)}`} className="badge badge-warn">
              {`${tillName.get(g.till_id) ?? 'Unknown till'}: journal missing seq ${String(g.gap_from)}–${String(g.gap_to)}`}
            </li>
          ))}
        </ul>
      ) : null}
      {readings.isPending ? <p role="status">Loading…</p> : null}
      {readings.error ? (
        <p className="form-error" role="alert">
          Could not load Z readings: {readings.error.message}
        </p>
      ) : null}
      {readings.data ? (
        <div className="table-scroll">
          <Table
            caption="Z readings"
            columns={[
              'Till',
              'Date',
              'Z counter',
              'Reset counter',
              'Invoices',
              'Net',
              'Grand total (old → new)',
              'Warnings',
            ]}
            isEmpty={rows.length === 0}
            empty="No Z readings in this date range."
          >
            {rows.map((r) => (
              <tr key={r.event_id}>
                <td>{tillName.get(r.till_id) ?? 'Unknown till'}</td>
                <td>{r.business_date}</td>
                <td className="num num-cell">{r.z_counter}</td>
                <td className="num num-cell">{r.gt_reset_counter}</td>
                <td className="num">
                  {r.first_invoice && r.last_invoice
                    ? `${r.first_invoice} – ${r.last_invoice}`
                    : 'No invoices'}
                </td>
                <td className="num num-cell">{pesos(r.net_sales)}</td>
                <td className="num num-cell">
                  {`${pesos(r.old_grand_total)} → ${pesos(r.new_grand_total)}`}
                </td>
                <td>
                  {r.continuity_ok ? null : <span className="badge badge-warn">GT continuity</span>}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      ) : null}

      <ExportPanel
        tillId={tillId}
        onTill={setTillId}
        tills={visibleTills.map((t) => ({ id: t.id, name: t.name }))}
        from={filters.from}
        to={filters.to}
        fetchEvents={(t) => fetchJournalEvents(supabase, t, filters.from, filters.to)}
        tillLabel={tillName.get(tillId) ?? tillId}
      />
    </div>
  );
}

function ExportPanel({
  tillId,
  onTill,
  tills,
  from,
  to,
  fetchEvents,
  tillLabel,
}: {
  tillId: string;
  onTill: (id: string) => void;
  tills: { id: string; name: string }[];
  from: string;
  to: string;
  fetchEvents: (tillId: string) => ReturnType<typeof fetchJournalEvents>;
  tillLabel: string;
}) {
  const [busy, setBusy] = useState<'csv' | 'txt' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: 'csv' | 'txt') {
    setBusy(kind);
    setError(null);
    try {
      const events = await fetchEvents(tillId);
      const base = `journal-${tillLabel.replace(/[^A-Za-z0-9_-]+/g, '_')}-${from}_${to}`;
      if (kind === 'csv') downloadText(`${base}.csv`, journalCsv(events), 'text/csv');
      else downloadText(`${base}.txt`, journalText(events), 'text/plain');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card stack" aria-labelledby="export-heading">
      <h2 id="export-heading">Export journal for BIR</h2>
      <p className="field-hint">
        One till, business dates {from} to {to} (set above). The text journal ends CHAIN OK when
        every event links to the one before it.
      </p>
      <div className="filters">
        <SelectField label="Export till" value={tillId} onChange={onTill}>
          <option value="">Choose a till</option>
          {tills.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
        <Button
          variant="quiet"
          disabled={!tillId || busy !== null}
          loading={busy === 'csv'}
          onClick={() => void run('csv')}
        >
          Download CSV
        </Button>
        <Button
          variant="quiet"
          disabled={!tillId || busy !== null}
          loading={busy === 'txt'}
          onClick={() => void run('txt')}
        >
          Download journal (.txt)
        </Button>
      </div>
      {error ? (
        <p className="form-error" role="alert">
          Could not export: {error}
        </p>
      ) : null}
    </section>
  );
}
