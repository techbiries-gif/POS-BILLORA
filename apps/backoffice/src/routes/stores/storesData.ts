import { formatManila } from '@pos-base/core';
import { useQuery } from '@tanstack/react-query';
import { useCurrentBusiness } from '../../lib/business';
import { useSupabase } from '../../lib/supabase';

export interface StoreRow {
  id: string;
  name: string;
  address: string;
  branch_code: string;
  business_day_cutoff: string;
  receipt_footer_lines: string[] | null;
  active: boolean;
}

export interface PrinterRow {
  id: string;
  store_id: string;
  name: string;
  host: string;
  port: number;
  width: 42 | 48;
  active: boolean;
}

export interface TillRow {
  id: string;
  store_id: string;
  name: string;
  min: string;
  machine_serial_no: string;
  ptu_no: string;
  ptu_issued_on: string | null;
  invoice_serial_width: number;
  receipt_printer_id: string | null;
  /** Derived in the database: false once the till is retired. */
  active: boolean;
  status: TillStatus;
  retired_by: 'till' | 'override' | 'owner' | null;
}

export type TillStatus = 'active' | 'retiring' | 'retired';

/** One row of `till_sync_overview(store)`: what has and has not reached the hub and the cloud. */
export interface TillOverviewRow {
  till_id: string;
  name: string;
  status: TillStatus;
  retiring_since: string | null;
  retired_at: string | null;
  retired_by: 'till' | 'override' | 'owner' | null;
  cloud_contiguous_seq: number;
  hub_contiguous_seq: number | null;
  reported_head_seq: number | null;
  unsent_sales: number | null;
  last_seen_at: string | null;
  sealed: boolean;
  waiting_records: number;
  /** Retiring, no records in the cloud or at the hub, and no pairing code ever issued. */
  can_finish_unused: boolean;
}

export interface HubRow {
  id: string;
  store_id: string;
  auth_user_id: string | null;
  hostname: string | null;
  lan_ip: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
}

export interface PairingStatusRow {
  till_id: string;
  expires_at: string;
}

export const STORE_COLUMNS =
  'id, name, address, branch_code, business_day_cutoff, receipt_footer_lines, active';
export const PRINTER_COLUMNS = 'id, store_id, name, host, port, width, active';
export const TILL_COLUMNS =
  'id, store_id, name, min, machine_serial_no, ptu_no, ptu_issued_on, invoice_serial_width, receipt_printer_id, active, status, retired_by';
// Never select claim_code_hash.
export const HUB_COLUMNS = 'id, store_id, auth_user_id, hostname, lan_ip, last_seen_at, revoked_at';

export function useStoresBusinessId(): string {
  const { businessId } = useCurrentBusiness();
  if (!businessId) throw new Error('Store screens need a business');
  return businessId;
}

type StoresTable = 'stores' | 'printers' | 'tills' | 'hubs' | 'till_pairing_status';

/** Untyped read builder: the column lists above are checked by the database contract test. */
interface LooseRead {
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
}

function useRows<T>(table: StoresTable, columns: string, businessId: string, order: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['stores', table, businessId],
    queryFn: async (): Promise<T[]> => {
      const res = await (supabase as unknown as { from(t: string): LooseRead })
        .from(table)
        .select(columns)
        .eq('business_id', businessId)
        .order(order);
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as T[];
    },
  });
}

export const useStores = (b: string) => useRows<StoreRow>('stores', STORE_COLUMNS, b, 'name');
export const usePrinters = (b: string) =>
  useRows<PrinterRow>('printers', PRINTER_COLUMNS, b, 'name');
export const useTills = (b: string) => useRows<TillRow>('tills', TILL_COLUMNS, b, 'name');
export const useHubs = (b: string) => useRows<HubRow>('hubs', HUB_COLUMNS, b, 'created_at');
export const usePairingStatus = (b: string) =>
  useRows<PairingStatusRow>('till_pairing_status', 'till_id, expires_at', b, 'expires_at');

/** Retire status of every till of a store, with what is still on its way. Never throws: null when unavailable. */
export function useTillOverview(storeId: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['stores', 'till_sync_overview', storeId],
    queryFn: async (): Promise<TillOverviewRow[]> => {
      const res = await supabase.rpc('till_sync_overview', { p_store: storeId });
      if (res.error || !Array.isArray(res.data)) return [];
      return res.data as unknown as TillOverviewRow[];
    },
  });
}

/** The hub that currently serves a store, if any (claimed and not revoked). */
export function activeHub(hubs: HubRow[], storeId: string): HubRow | null {
  return (
    hubs.find((h) => h.store_id === storeId && h.auth_user_id !== null && h.revoked_at === null) ??
    null
  );
}

export function hubAddress(hubs: HubRow[], storeId: string): string | null {
  const h = activeHub(hubs, storeId);
  return h?.hostname ? `https://${h.hostname}` : null;
}

export function formatWhen(iso: string | null): string {
  if (!iso) return 'never';
  try {
    return formatManila(iso, 'minute'); // store time (Asia/Manila), not the browser's zone
  } catch {
    return iso;
  }
}

/** Reads the error code from a non-2xx Edge Function response; never throws. */
export async function functionErrorCode(error: unknown): Promise<string | null> {
  try {
    const context = (error as { context?: unknown } | null)?.context;
    if (context instanceof Response) {
      const body = (await context.json()) as { error?: unknown };
      if (typeof body.error === 'string') return body.error;
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** Why a printer address is refused; also the message for the database's printer_host_not_private. */
export const PRIVATE_HOST_MESSAGE =
  "Use the printer's address on the store's local network, such as 192.168.1.50 or printer.local. The print helper on the till can only reach printers on the same local network, so internet addresses, localhost and 127.x addresses can't be used.";

export const RLS_MESSAGE = 'Only owners and admins can change stores and tills.';

/** Plain-language message for a save error from stores / printers / tills. */
export function saveMessage(error: { message: string; code?: string }, duplicate: string): string {
  const m = error.message;
  if (/till_registration_locked/.test(m))
    return "This till has issued invoices, so its MIN and serial can't change. Register a new till instead.";
  if (/printer_host_not_private/.test(m)) return PRIVATE_HOST_MESSAGE;
  if (/printer_store_mismatch/.test(m)) return 'The receipt printer must belong to the same store.';
  if (error.code === '23505' || /duplicate key|unique/i.test(m)) return duplicate;
  if (/row-level security|permission denied/i.test(m)) return RLS_MESSAGE;
  return m;
}
