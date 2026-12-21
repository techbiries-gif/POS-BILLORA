import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { centavos, formatPesos, parsePesos } from '@pos-base/core';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Toast } from '../../components/Toast';
import { useSupabase } from '../../lib/supabase';
import { useToast } from '../business/useToast';
import {
  LEVELS,
  TAX_CLASSES,
  friendlyError,
  MENU_COLUMNS,
  useBusinessRows,
  useMenuBusinessId,
  type DepartmentRow,
  type SalesCategoryRow,
} from './menuData';

interface PluRow {
  id: string;
  code: string;
  name: string;
  name_alt: string | null;
  department_id: string | null;
  tax_class: string;
  sc_pwd_eligible: boolean;
  open_price: boolean;
  active: boolean;
}

interface PriceRow {
  level: number;
  price: number;
}

const CODE_RE = /^[0-9A-Za-z-]{1,20}$/;
export const PLU_COLUMNS =
  'id, code, name, name_alt, department_id, tax_class, sc_pwd_eligible, open_price, active';
const BAD_PRICE = 'Enter a price like 150 or 1,250.00';

export function PluEditor() {
  const { pluId } = useParams();
  const businessId = useMenuBusinessId();
  const supabase = useSupabase();
  const departments = useBusinessRows<DepartmentRow>(
    'departments',
    businessId,
    MENU_COLUMNS.departments,
    'code',
  );
  const categories = useBusinessRows<SalesCategoryRow>(
    'sales_categories',
    businessId,
    MENU_COLUMNS.sales_categories,
    'sort_order',
  );
  const existing = useQuery({
    queryKey: ['menu', 'plu', pluId],
    enabled: pluId !== undefined,
    queryFn: async () => {
      const [plu, prices] = await Promise.all([
        supabase
          .from('plus')
          .select(PLU_COLUMNS)
          .eq('id', pluId ?? '')
          .maybeSingle(),
        supabase
          .from('plu_prices')
          .select('level, price')
          .eq('plu_id', pluId ?? ''),
      ]);
      if (plu.error) throw new Error(plu.error.message);
      if (prices.error) throw new Error(prices.error.message);
      return { plu: plu.data as PluRow | null, prices: (prices.data ?? []) as PriceRow[] };
    },
  });

  const failure = departments.error ?? categories.error ?? existing.error;
  const ready =
    departments.data && categories.data && (pluId === undefined || existing.data !== undefined);
  return (
    <div className="stack">
      <p>
        <Link to="/menu">← All items</Link>
      </p>
      {failure ? (
        <p className="form-error" role="alert">
          Could not load the item: {failure.message}
        </p>
      ) : null}
      {!ready && !failure ? <p role="status">Loading…</p> : null}
      {ready && pluId !== undefined && !existing.data?.plu ? <p>That item was not found.</p> : null}
      {ready && (pluId === undefined || existing.data?.plu) ? (
        <PluForm
          key={pluId ?? 'new'}
          businessId={businessId}
          plu={existing.data?.plu ?? null}
          savedPrices={existing.data?.prices ?? []}
          departments={departments.data}
          categories={categories.data}
        />
      ) : null}
    </div>
  );
}

function PluForm({
  businessId,
  plu,
  savedPrices,
  departments,
  categories,
}: {
  businessId: string;
  plu: PluRow | null;
  savedPrices: PriceRow[];
  departments: DepartmentRow[];
  categories: SalesCategoryRow[];
}) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { message, show } = useToast();
  const [code, setCode] = useState(plu?.code ?? '');
  const [name, setName] = useState(plu?.name ?? '');
  const [nameAlt, setNameAlt] = useState(plu?.name_alt ?? '');
  const [dept, setDept] = useState(plu?.department_id ?? '');
  const [tax, setTax] = useState(plu?.tax_class ?? 'vatable');
  const [scPwd, setScPwd] = useState(plu?.sc_pwd_eligible ?? true);
  const [openPrice, setOpenPrice] = useState(plu?.open_price ?? false);
  const [active, setActive] = useState(plu?.active ?? true);
  const [prices, setPrices] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      savedPrices.map((p) => [p.level, formatPesos(centavos(p.price), { thousands: false })]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const justCreated = (location.state as { saved?: boolean } | null)?.saved === true;
  useEffect(() => {
    if (justCreated) show('Saved');
  }, [justCreated, show]);

  const categoryNames = (level: number) =>
    categories
      .filter((c) => c.active && c.price_level === level)
      .map((c) => c.name)
      .join(', ');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaveError(null);
    const next: Record<string, string> = {};
    if (!CODE_RE.test(code.trim())) next.code = 'Code must be 1-20 letters, digits or dashes';
    if (!name.trim()) next.name = 'Name is required';
    const toSave: { level: number; price: number }[] = [];
    for (const level of LEVELS) {
      const raw = (prices[level] ?? '').trim();
      if (raw === '') continue;
      try {
        toSave.push({ level, price: parsePesos(raw) });
      } catch {
        next[`level${String(level)}`] = BAD_PRICE;
      }
    }
    if (!openPrice && !toSave.some((p) => p.level === 1)) {
      next.level1 = 'Level 1 price is required unless the item is open-price';
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    const payload = {
      code: code.trim(),
      name: name.trim(),
      name_alt: nameAlt.trim() || null,
      department_id: dept || null,
      tax_class: tax,
      sc_pwd_eligible: scPwd,
      open_price: openPrice,
      active,
    };
    let pluId = plu?.id ?? null;
    if (pluId === null) {
      const res = await supabase
        .from('plus')
        .insert({ business_id: businessId, ...payload })
        .select('id')
        .single();
      if (res.error) return fail(res.error.message);
      pluId = (res.data as { id: string }).id;
    } else {
      const res = await supabase.from('plus').update(payload).eq('id', pluId);
      if (res.error) return fail(res.error.message);
    }
    // Not upsert: PostgREST's upsert also sets plu_id/business_id/level on conflict, and only
    // price is updatable for the back office. Insert new levels, update changed ones.
    const saved = new Map(savedPrices.map((p) => [p.level, p.price]));
    const added = toSave.filter((p) => !saved.has(p.level));
    if (added.length > 0) {
      const res = await supabase
        .from('plu_prices')
        .insert(added.map((p) => ({ plu_id: pluId, business_id: businessId, ...p })));
      if (res.error) return fail(res.error.message);
    }
    for (const { level, price } of toSave) {
      if (!saved.has(level) || saved.get(level) === price) continue;
      const res = await supabase
        .from('plu_prices')
        .update({ price })
        .eq('plu_id', pluId)
        .eq('level', level);
      if (res.error) return fail(res.error.message);
    }
    const cleared = savedPrices.filter((p) => !toSave.some((s) => s.level === p.level));
    for (const { level } of cleared) {
      const res = await supabase.from('plu_prices').delete().eq('plu_id', pluId).eq('level', level);
      if (res.error) return fail(res.error.message);
    }
    setBusy(false);
    await queryClient.invalidateQueries({ queryKey: ['menu'] });
    if (plu) show('Saved');
    else navigate(`/menu/items/${pluId}`, { replace: true, state: { saved: true } });
  }

  function fail(message: string) {
    setBusy(false);
    setSaveError(friendlyError(message));
  }

  return (
    <section className="card" aria-labelledby="plu-heading">
      <h2 id="plu-heading">{plu ? `Edit ${plu.name}` : 'New item'}</h2>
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
        <Field
          label="Alternate name"
          hint="Optional, for example the local name"
          value={nameAlt}
          onChange={(e) => setNameAlt(e.target.value)}
        />
        <div className="field">
          <label htmlFor="plu-dept">Department</label>
          <select id="plu-dept" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">None</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="plu-tax">Tax class</label>
          <select id="plu-tax" value={tax} onChange={(e) => setTax(e.target.value)}>
            {TAX_CLASSES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={scPwd} onChange={(e) => setScPwd(e.target.checked)} />
          Eligible for senior citizen / PWD discount
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={openPrice}
            onChange={(e) => setOpenPrice(e.target.checked)}
          />
          Open price (cashier types the price)
        </label>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active
        </label>
        <fieldset className="price-grid">
          <legend>Prices in pesos</legend>
          <p className="field-hint">Leave a level empty if the item is not sold at that level.</p>
          {LEVELS.map((level) => {
            const names = categoryNames(level);
            return (
              <Field
                key={level}
                label={names ? `Level ${String(level)} · ${names}` : `Level ${String(level)}`}
                inputMode="decimal"
                value={prices[level] ?? ''}
                error={errors[`level${String(level)}`]}
                onChange={(e) => setPrices((p) => ({ ...p, [level]: e.target.value }))}
              />
            );
          })}
        </fieldset>
        {saveError ? (
          <p className="form-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="form-actions">
          <Button type="submit" loading={busy}>
            Save item
          </Button>
          <Link to="/menu">Cancel</Link>
        </div>
      </form>
      <Toast message={message} />
    </section>
  );
}
