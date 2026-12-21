import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { centavos, formatPesos } from '@pos-base/core';
import { Table } from '../../components/Table';
import { useSupabase } from '../../lib/supabase';
import {
  MENU_COLUMNS,
  TAX_CLASSES,
  useBusinessRows,
  useMenuBusinessId,
  type DepartmentRow,
} from './menuData';

interface PluRow {
  id: string;
  code: string;
  name: string;
  department_id: string | null;
  tax_class: string;
  active: boolean;
}

interface PriceRow {
  plu_id: string;
  level: number;
  price: number;
}

export function PluList() {
  const businessId = useMenuBusinessId();
  const supabase = useSupabase();
  const [search, setSearch] = useState('');
  const plus = useBusinessRows<PluRow>('plus', businessId, MENU_COLUMNS.plus, 'code');
  const departments = useBusinessRows<DepartmentRow>(
    'departments',
    businessId,
    MENU_COLUMNS.departments,
    'code',
  );
  const prices = useQuery({
    queryKey: ['menu', 'plu_prices', businessId],
    queryFn: async (): Promise<PriceRow[]> => {
      const res = await supabase
        .from('plu_prices')
        .select('plu_id, level, price')
        .eq('business_id', businessId);
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as PriceRow[];
    },
  });

  const levelOne = useMemo(
    () => new Map((prices.data ?? []).filter((p) => p.level === 1).map((p) => [p.plu_id, p.price])),
    [prices.data],
  );
  const deptName = useMemo(
    () => new Map((departments.data ?? []).map((d) => [d.id, d.name])),
    [departments.data],
  );
  const needle = search.trim().toLowerCase();
  const shown = (plus.data ?? []).filter(
    (p) =>
      needle === '' ||
      p.name.toLowerCase().includes(needle) ||
      p.code.toLowerCase().includes(needle),
  );

  return (
    <div className="stack">
      <div className="form-actions">
        <div className="field">
          <label htmlFor="plu-search">Search items</label>
          <input
            id="plu-search"
            type="search"
            placeholder="Name or code"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Link className="btn btn-primary" to="/menu/items/new">
          New item
        </Link>
      </div>
      {plus.isPending ? <p role="status">Loading…</p> : null}
      {plus.error ? (
        <p className="form-error" role="alert">
          Could not load items: {plus.error.message}
        </p>
      ) : null}
      {plus.data ? (
        <Table
          caption="Items"
          columns={['Code', 'Name', 'Department', 'Tax', 'Level 1 price', 'Status']}
          isEmpty={shown.length === 0}
          empty={needle ? 'No items match your search.' : 'No items yet. Add one or import a CSV.'}
        >
          {shown.map((p) => {
            const price = levelOne.get(p.id);
            return (
              <tr key={p.id}>
                <td>{p.code}</td>
                <td>
                  <Link to={`/menu/items/${p.id}`}>{p.name}</Link>
                </td>
                <td>{(p.department_id && deptName.get(p.department_id)) || '—'}</td>
                <td>{TAX_CLASSES.find((t) => t.value === p.tax_class)?.label ?? p.tax_class}</td>
                <td>{price === undefined ? '—' : formatPesos(centavos(price))}</td>
                <td>{p.active ? 'Active' : 'Inactive'}</td>
              </tr>
            );
          })}
        </Table>
      ) : null}
    </div>
  );
}
