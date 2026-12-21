import { useId, type ReactNode } from 'react';
import type { StoreOpt } from './salesData';

export interface Filters {
  storeId: string;
  from: string;
  to: string;
}

export function SelectField({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </div>
  );
}

export function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** Store + date-range filter row shared by the sales screens. */
export function SalesFilters({
  filters,
  onChange,
  stores,
  extra,
}: {
  filters: Filters;
  onChange: (f: Filters) => void;
  stores: StoreOpt[];
  extra?: ReactNode;
}) {
  return (
    <div className="filters">
      <SelectField
        label="Store"
        value={filters.storeId}
        onChange={(storeId) => onChange({ ...filters, storeId })}
      >
        <option value="">All stores</option>
        {stores.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      <DateField
        label="From"
        value={filters.from}
        onChange={(from) => onChange({ ...filters, from })}
      />
      <DateField label="To" value={filters.to} onChange={(to) => onChange({ ...filters, to })} />
      {extra}
    </div>
  );
}
