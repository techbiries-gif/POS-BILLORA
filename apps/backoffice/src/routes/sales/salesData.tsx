import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useCurrentBusiness } from '../../lib/business';
import { useSupabase } from '../../lib/supabase';

/** Business date today in Asia/Manila (YYYY-MM-DD). */
export function manilaToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

function shiftDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The last 14 days, ending today. */
export function defaultRange(today: string): { from: string; to: string } {
  return { from: shiftDays(today, -13), to: today };
}

const TodayContext = createContext<string | null>(null);
/** Lets tests pin "today". */
export const TodayProvider = TodayContext.Provider;
export function useToday(): string {
  return useContext(TodayContext) ?? manilaToday();
}

export function useSalesBusinessId(): string {
  const { businessId } = useCurrentBusiness();
  if (!businessId) throw new Error('Sales screens need a business');
  return businessId;
}

export interface StoreOpt {
  id: string;
  name: string;
}
export interface TillOpt {
  id: string;
  store_id: string;
  name: string;
}

export function useStoreOptions(businessId: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['sales', 'stores', businessId],
    queryFn: async (): Promise<StoreOpt[]> => {
      const res = await supabase
        .from('stores')
        .select('id, name')
        .eq('business_id', businessId)
        .order('name');
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as StoreOpt[];
    },
  });
}

export function useTillOptions(businessId: string) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['sales', 'tills', businessId],
    queryFn: async (): Promise<TillOpt[]> => {
      const res = await supabase
        .from('tills')
        .select('id, store_id, name')
        .eq('business_id', businessId)
        .order('name');
      if (res.error) throw new Error(res.error.message);
      return (res.data ?? []) as unknown as TillOpt[];
    },
  });
}
