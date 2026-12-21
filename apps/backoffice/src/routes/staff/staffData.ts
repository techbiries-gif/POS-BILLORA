import { useQuery } from '@tanstack/react-query';
import { useCurrentBusiness } from '../../lib/business';
import { useSupabase } from '../../lib/supabase';

export type StaffRole = 'cashier' | 'supervisor' | 'manager';

export const ROLES: { value: StaffRole; label: string }[] = [
  { value: 'cashier', label: 'Cashier' },
  { value: 'supervisor', label: 'Supervisor (can approve voids and refunds)' },
  { value: 'manager', label: 'Manager' },
];

export function roleLabel(role: string): string {
  return ROLES.find((r) => r.value === role)?.label.split(' (')[0] ?? role;
}

export interface StaffRow {
  id: string;
  employee_no: string;
  name: string;
  role: StaffRole;
  store_ids: string[];
  active: boolean;
  has_pin: boolean;
}

export interface StoreRow {
  id: string;
  name: string;
  active: boolean;
}

export const STAFF_COLUMNS = 'id, employee_no, name, role, store_ids, active, has_pin';

export function useStaffBusinessId(): string {
  const { businessId } = useCurrentBusiness();
  if (!businessId) throw new Error('Staff screens need a business');
  return businessId;
}

export function useStaffRows(businessId: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['staff', businessId],
    queryFn: async (): Promise<StaffRow[]> => {
      const res = await supabase
        .from('staff_public')
        .select(STAFF_COLUMNS)
        .eq('business_id', businessId)
        .order('employee_no');
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as StaffRow[];
    },
  });
}

export function useStoreRows(businessId: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['staff', 'stores', businessId],
    queryFn: async (): Promise<StoreRow[]> => {
      const res = await supabase
        .from('stores')
        .select('id, name, active')
        .eq('business_id', businessId)
        .order('name');
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as StoreRow[];
    },
  });
}
