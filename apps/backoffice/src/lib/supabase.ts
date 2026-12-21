import { createContext, createElement, useContext, type ReactNode } from 'react';
import { createClient, type SupabaseClient as BaseClient } from '@supabase/supabase-js';
import type { Database } from '@pos-base/cloud-contract';

/** Typed against the real schema (generated from the migrations), so tsc catches drift. */
export type SupabaseClient = BaseClient<Database>;

let defaultClient: SupabaseClient | undefined;

/** The real client, created on first use so tests never need env vars. */
export function getSupabase(): SupabaseClient {
  defaultClient ??= createClient<Database>(
    import.meta.env.VITE_SUPABASE_URL as string,
    import.meta.env.VITE_SUPABASE_ANON_KEY as string,
  );
  return defaultClient;
}

const SupabaseContext = createContext<SupabaseClient | null>(null);

export function SupabaseProvider({
  client,
  children,
}: {
  client?: SupabaseClient;
  children: ReactNode;
}) {
  return createElement(SupabaseContext.Provider, { value: client ?? getSupabase() }, children);
}

export function useSupabase(): SupabaseClient {
  return useContext(SupabaseContext) ?? getSupabase();
}
