import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { z } from 'zod';
import { useSupabase } from './supabase';

interface SessionState {
  session: Session | null;
  loading: boolean;
}

const SessionContext = createContext<SessionState>({ session: null, loading: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = useSupabase();
  const [state, setState] = useState<SessionState>({ session: null, loading: true });

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setState((s) => (s.loading ? { session: data.session, loading: false } : s));
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setState({ session, loading: false });
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [supabase]);

  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}

const whoamiSchema = z.object({
  isPlatformAdmin: z.boolean(),
  memberships: z.array(z.object({ businessId: z.string(), role: z.enum(['owner', 'admin']) })),
});

export type Whoami = z.infer<typeof whoamiSchema>;

export function useWhoami(enabled = true) {
  const supabase = useSupabase();
  return useQuery({
    queryKey: ['whoami'],
    enabled,
    queryFn: async (): Promise<Whoami> => {
      const { data, error } = await supabase.rpc('app_whoami');
      if (error) throw new Error(error.message);
      return whoamiSchema.parse(data);
    },
  });
}

export function NotFound() {
  return (
    <main className="page-center">
      <h1>Page not found</h1>
      <p>The page you are looking for does not exist.</p>
    </main>
  );
}

export function RequireAuth() {
  const { session, loading } = useSession();
  if (loading) return <p role="status">Loading…</p>;
  if (!session) return <Navigate to="/sign-in" replace />;
  return <Outlet />;
}

export function RequirePlatformAdmin() {
  const { data, isPending } = useWhoami();
  if (isPending) return <p role="status">Loading…</p>;
  if (!data?.isPlatformAdmin) return <NotFound />;
  return <Outlet />;
}
