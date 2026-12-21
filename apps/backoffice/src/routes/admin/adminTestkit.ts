import { vi } from 'vitest';
import { fakeSession, fakeSupabase } from '../../test/fakeSupabase';
import { withTables } from '../../test/fakeTables';

type Row = Record<string, unknown>;
type Reply = { data: unknown; error: { message: string } | null };

/** A fake client signed in as a platform admin (or not), with tables, rpc and functions spies. */
export function adminFake(
  tables: Record<string, Row[]> = {},
  opts: {
    isPlatformAdmin?: boolean;
    role?: 'owner' | 'admin';
    errors?: Record<string, string>;
    rpc?: (fn: string, args: unknown) => Reply;
    invoke?: () => Reply;
  } = {},
) {
  const fake = fakeSupabase({ session: fakeSession() });
  const isPlatformAdmin = opts.isPlatformAdmin ?? true;
  const whoami = {
    isPlatformAdmin,
    memberships: isPlatformAdmin ? [] : [{ businessId: 'b1', role: opts.role ?? 'owner' }],
  };
  fake.rpc.mockImplementation((async (fn: string, args: unknown) =>
    fn === 'app_whoami'
      ? { data: whoami, error: null }
      : (opts.rpc?.(fn, args) ?? { data: null, error: null })) as never);
  const invoke = vi.fn(async () => opts.invoke?.() ?? { data: { status: 'invited' }, error: null });
  (fake.client as unknown as { functions: { invoke: typeof invoke } }).functions = { invoke };
  const t = withTables(fake.client, tables, opts.errors);
  return { ...fake, ...t, invoke };
}
