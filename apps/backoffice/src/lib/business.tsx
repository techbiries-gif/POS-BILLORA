import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useWhoami } from './auth';
import { useSupabase } from './supabase';

export const BUSINESS_STORAGE_KEY = 'pos-base.backoffice.business';

export interface BusinessSummary {
  id: string;
  registered_name: string;
  trade_name: string | null;
}

export interface CurrentBusiness {
  businessId: string | null;
  setBusinessId: (id: string) => void;
  businesses: BusinessSummary[];
  isLoading: boolean;
}

const CurrentBusinessContext = createContext<CurrentBusiness | null>(null);

function readStored(): string | null {
  try {
    return window.localStorage.getItem(BUSINESS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(id: string): void {
  try {
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, id);
  } catch {
    /* storage blocked: the pick just doesn't persist */
  }
}

export function businessLabel(b: BusinessSummary): string {
  return b.trade_name ? `${b.trade_name} (${b.registered_name})` : b.registered_name;
}

/** Loads the businesses RLS lets this user see and tracks the current pick. */
export function BusinessProvider({ children }: { children: ReactNode }) {
  const supabase = useSupabase();
  const whoami = useWhoami();
  const list = useQuery({
    queryKey: ['businesses'],
    enabled: whoami.isSuccess,
    queryFn: async (): Promise<BusinessSummary[]> => {
      const { data, error } = await supabase
        .from('businesses')
        .select('id, registered_name, trade_name');
      if (error) throw new Error(error.message);
      return (data ?? []) as BusinessSummary[];
    },
  });
  const [picked, setPicked] = useState<string | null>(readStored);

  const businesses = useMemo(() => list.data ?? [], [list.data]);
  const businessId = businesses.some((b) => b.id === picked) ? picked : (businesses[0]?.id ?? null);

  const setBusinessId = useCallback((id: string) => {
    setPicked(id);
    writeStored(id);
  }, []);

  const value = useMemo<CurrentBusiness>(
    () => ({
      businessId,
      setBusinessId,
      businesses,
      isLoading: whoami.isPending || (whoami.isSuccess && list.isPending),
    }),
    [businessId, setBusinessId, businesses, whoami.isPending, whoami.isSuccess, list.isPending],
  );

  return (
    <CurrentBusinessContext.Provider value={value}>{children}</CurrentBusinessContext.Provider>
  );
}

export function useCurrentBusiness(): CurrentBusiness {
  const ctx = useContext(CurrentBusinessContext);
  if (!ctx) throw new Error('useCurrentBusiness must be used inside <BusinessProvider>');
  return ctx;
}
