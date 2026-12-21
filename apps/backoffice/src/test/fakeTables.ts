import type { SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';

type Row = Record<string, unknown>;

/**
 * Adds a minimal `from(table)` query builder to a fake client. Supports
 * select / eq / order / single / update / upsert / insert / delete; every call is
 * recorded on the spies (`remove` gets the table and its eq filters).
 * `select` resolves with the table's rows (single -> first row); `insert(...).select().single()`
 * resolves with the payload plus `id: 'new-id'`.
 * `errors` maps a table name to an error message: every query on it fails.
 */
export function withTables(
  client: SupabaseClient,
  tables: Record<string, Row[]>,
  errors: Record<string, string> = {},
) {
  const update = vi.fn();
  const upsert = vi.fn();
  const select = vi.fn();
  const insert = vi.fn();
  const remove = vi.fn();
  const from = vi.fn((table: string) => {
    let op: 'select' | 'update' | 'upsert' | 'insert' | 'delete' = 'select';
    let inserted: Row | undefined;
    let single = false;
    const filters: [string, unknown][] = [];
    const bounds: [string, 'gte' | 'lte', string | number][] = [];
    let sortBy: { col: string; ascending: boolean } | undefined;
    let window: [number, number] | undefined;
    const builder = {
      select: (cols?: string) => {
        if (op === 'select') select(table, cols);
        return builder;
      },
      update: (payload: Row) => {
        op = 'update';
        update(table, payload);
        return builder;
      },
      upsert: (rows: Row | Row[]) => {
        op = 'upsert';
        upsert(table, rows);
        return builder;
      },
      insert: (row: Row) => {
        op = 'insert';
        inserted = row;
        insert(table, row);
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      order: (col: string, o?: { ascending?: boolean }) => {
        sortBy = { col, ascending: o?.ascending ?? true };
        return builder;
      },
      gte: (col: string, val: string | number) => {
        bounds.push([col, 'gte', val]);
        return builder;
      },
      lte: (col: string, val: string | number) => {
        bounds.push([col, 'lte', val]);
        return builder;
      },
      range: (from: number, to: number) => {
        window = [from, to];
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        return builder;
      },
      single: () => {
        single = true;
        return builder;
      },
      maybeSingle: () => {
        single = true;
        return builder;
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        let rows = (tables[table] ?? [])
          .filter((r) => filters.every(([c, v]) => r[c] === v))
          .filter((r) =>
            bounds.every(([c, op, v]) => {
              const x = r[c] as string | number;
              return op === 'gte' ? x >= v : x <= v;
            }),
          );
        if (sortBy) {
          const { col, ascending } = sortBy;
          rows = [...rows].sort(
            (a, b) =>
              ((a[col] as string | number) < (b[col] as string | number) ? -1 : 1) *
              (ascending ? 1 : -1),
          );
        }
        if (window) rows = rows.slice(window[0], window[1] + 1);
        if (op === 'delete') remove(table, Object.fromEntries(filters));
        const failure = errors[table];
        const result = failure
          ? { data: null, error: { message: failure } }
          : op === 'select'
            ? { data: single ? (rows[0] ?? null) : rows, error: null }
            : op === 'insert'
              ? { data: { id: 'new-id', ...inserted }, error: null }
              : { data: null, error: null };
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return builder;
  });
  (client as unknown as { from: typeof from }).from = from;
  return { from, update, upsert, select, insert, remove };
}
