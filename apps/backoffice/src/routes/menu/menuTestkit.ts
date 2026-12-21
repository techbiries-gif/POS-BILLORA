import { adminFake } from '../admin/adminTestkit';

type Row = Record<string, unknown>;

export const BUSINESS = { id: 'b1', registered_name: 'Alpha Foods Inc', trade_name: 'Alpha' };

export const SALES_CATEGORIES = [
  { id: 'c1', business_id: 'b1', name: 'Dine In', price_level: 1, active: true },
  { id: 'c2', business_id: 'b1', name: 'Take Out', price_level: 1, active: true },
  { id: 'c3', business_id: 'b1', name: 'Delivery', price_level: 3, active: true },
  { id: 'c4', business_id: 'b1', name: 'Old Menu', price_level: 2, active: false },
];

/** A fake client signed in as the owner of business b1, with menu tables. */
export function menuFake(
  tables: Record<string, Row[]> = {},
  rpc?: (fn: string, args: unknown) => { data: unknown; error: { message: string } | null },
) {
  return adminFake(
    { businesses: [BUSINESS], ...tables },
    { isPlatformAdmin: false, ...(rpc ? { rpc } : {}) },
  );
}
