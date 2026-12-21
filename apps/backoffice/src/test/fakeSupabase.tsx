import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';
import { AuthProvider } from '../lib/auth';
import { SupabaseProvider } from '../lib/supabase';

export interface FakeOptions {
  session?: Session | null;
  signInError?: { message: string } | null;
  updateUserError?: { message: string } | null;
  resetError?: { message: string } | null;
  whoami?: unknown;
}

export function fakeSupabase(opts: FakeOptions = {}) {
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: opts.session ?? null }, error: null })),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    signInWithPassword: vi.fn(async () => ({
      data: {},
      error: opts.signInError ?? null,
    })),
    updateUser: vi.fn(async () => ({ data: {}, error: opts.updateUserError ?? null })),
    resetPasswordForEmail: vi.fn(async () => ({ data: {}, error: opts.resetError ?? null })),
  };
  const rpc = vi.fn(async () => ({ data: opts.whoami ?? null, error: null }));
  return { client: { auth, rpc } as unknown as SupabaseClient, auth, rpc };
}

export function fakeSession(): Session {
  return { access_token: 't', user: { id: 'u1' } } as unknown as Session;
}

export function renderApp(ui: ReactElement, client: SupabaseClient, route = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <SupabaseProvider client={client}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>
    </SupabaseProvider>,
  );
}
