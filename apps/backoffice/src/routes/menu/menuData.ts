import { useQuery } from '@tanstack/react-query';
import type { Database } from '@pos-base/cloud-contract';
import { useCurrentBusiness } from '../../lib/business';
import { useSupabase, type SupabaseClient } from '../../lib/supabase';

export const MENU_NOTE = 'One menu and price list for all your stores';

export const TAX_CLASSES = [
  { value: 'vatable', label: 'VATable' },
  { value: 'vat-exempt', label: 'VAT-exempt' },
  { value: 'zero-rated', label: 'Zero-rated' },
] as const;

export const LEVELS = Array.from({ length: 10 }, (_, i) => i + 1);

export interface DepartmentRow {
  id: string;
  code: string;
  name: string;
}

export interface SalesCategoryRow {
  id: string;
  name: string;
  price_level: number;
  tax_class_override: string | null;
  service_charge_bp: number;
  sort_order: number;
  active: boolean;
}

/** The current business id. Menu screens render only inside MenuLayout, which guarantees one. */
export function useMenuBusinessId(): string {
  const { businessId } = useCurrentBusiness();
  if (!businessId) throw new Error('Menu screens need a business');
  return businessId;
}

/** Business-scoped tables the menu screens read and write generically. */
export type MenuTable =
  'departments' | 'plus' | 'sales_categories' | 'tender_types' | 'void_reasons';

/**
 * Select lists for the generic readers below. Kept as constants so the database contract test
 * can check each column against the real schema (the generic helpers cannot be type-checked).
 */
export const MENU_COLUMNS = {
  departments: 'id, code, name',
  plus: 'id, code, name, department_id, tax_class, active',
  sales_categories:
    'id, name, price_level, tax_class_override, service_charge_bp, sort_order, active',
  tender_types: 'id, code, name, kind, opens_drawer, allows_change, requires_reference, active',
  void_reasons: 'id, code, label, kind, active',
} as const satisfies Record<MenuTable, string>;

/** The one place the generic helpers drop to an untyped query builder. */
interface LooseTable {
  select(columns: string): {
    eq(
      column: string,
      value: string,
    ): {
      order(
        column: string,
      ): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
    };
  };
  insert(row: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  update(row: Record<string, unknown>): {
    eq(column: string, value: string): PromiseLike<{ error: { message: string } | null }>;
  };
}

const loose = (supabase: SupabaseClient, table: MenuTable) =>
  supabase.from(table) as unknown as LooseTable;

/** All rows of a business-scoped table, ordered. */
export function useBusinessRows<T>(
  table: MenuTable,
  businessId: string,
  columns: string,
  orderBy: string,
) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['menu', table, businessId],
    queryFn: async (): Promise<T[]> => {
      const res = await loose(supabase, table)
        .select(columns)
        .eq('business_id', businessId)
        .order(orderBy);
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as T[];
    },
  });
}

/** Inserts (id null) or updates a row; returns an error message or null. */
export async function writeRow<K extends Exclude<MenuTable, 'plus'>>(
  supabase: SupabaseClient,
  table: K,
  id: string | null,
  payload: Database['public']['Tables'][K]['Update'],
  businessId: string,
): Promise<string | null> {
  const res =
    id === null
      ? await loose(supabase, table).insert({ business_id: businessId, ...payload })
      : await loose(supabase, table).update(payload).eq('id', id);
  return res.error ? friendlyError(res.error.message) : null;
}

export function friendlyError(message: string): string {
  if (/duplicate key|unique/i.test(message)) return 'That code is already in use.';
  if (/row-level security|permission denied|not_authorized/i.test(message)) {
    return 'Only owners and admins can change the menu.';
  }
  return message;
}
