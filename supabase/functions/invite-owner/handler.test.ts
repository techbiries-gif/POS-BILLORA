import { describe, expect, it } from 'vitest';
import { createHandler, type Deps } from './handler.ts';

const BIZ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BIZ_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BACKOFFICE = 'https://office.example.com';

/** In-memory stand-in for GoTrue admin plus the SQL functions (mimicking their behaviour). */
const setup = () => {
  const users = new Map<string, string>(); // email -> id
  const memberships = new Set<string>();
  const invites: { email: string; redirectTo: string }[] = [];
  const links: { email: string; redirectTo: string }[] = [];
  const businesses = new Set([BIZ_A, BIZ_B]);
  const platformAdmins = new Set(['jwt-admin']);
  let counter = 0;

  const deps: Deps = {
    config: { backofficeUrl: BACKOFFICE },
    callerRpc: (jwt, fn, args) => {
      if (fn !== 'invite_owner_check') throw new Error(`unexpected ${fn}`);
      if (!platformAdmins.has(jwt))
        return Promise.resolve({
          data: null,
          error: { message: 'not_platform_admin', code: '42501' },
        });
      if (!businesses.has(args.p_business as string))
        return Promise.resolve({
          data: null,
          error: { message: 'business_not_found', code: 'P0002' },
        });
      return Promise.resolve({ data: true, error: null });
    },
    serviceRpc: (fn, args) => {
      if (fn === 'auth_user_id_by_email')
        return Promise.resolve({ data: users.get(args.p_email as string) ?? null, error: null });
      if (fn === 'add_business_owner') {
        const key = `${args.p_business as string}|${args.p_user as string}`;
        const had = memberships.has(key);
        memberships.add(key);
        return Promise.resolve({ data: had ? 'exists' : 'added', error: null });
      }
      throw new Error(`unexpected ${fn}`);
    },
    admin: {
      inviteUserByEmail: (email, redirectTo) => {
        counter += 1;
        const id = `user-${counter}`;
        users.set(email, id);
        invites.push({ email, redirectTo });
        return Promise.resolve({ id });
      },
      sendMagicLink: (email, redirectTo) => {
        links.push({ email, redirectTo });
        return Promise.resolve();
      },
    },
  };
  return { users, memberships, invites, links, handler: createHandler(deps) };
};

const call = (
  handler: (r: Request) => Promise<Response>,
  body: unknown,
  jwt: string | null = 'jwt-admin',
  method = 'POST',
) =>
  handler(
    new Request('http://x/invite-owner', {
      method,
      headers: jwt ? { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' } : {},
      body: method === 'POST' ? JSON.stringify(body) : null,
    }),
  );

describe('invite-owner handler', () => {
  it('invites a new email and creates an owner membership', async () => {
    const t = setup();
    const res = await call(t.handler, { businessId: BIZ_A, email: '  New@Owner.COM ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'invited' });
    expect(t.users.has('new@owner.com')).toBe(true);
    expect([...t.memberships]).toEqual([`${BIZ_A}|user-1`]);
    expect(t.invites).toEqual([
      { email: 'new@owner.com', redirectTo: `${BACKOFFICE}/accept-invite` },
    ]);
  });

  it('repeat is already_registered, sends a magic link, keeps one membership', async () => {
    const t = setup();
    await call(t.handler, { businessId: BIZ_A, email: 'o@x.com' });
    const res = await call(t.handler, { businessId: BIZ_A, email: 'O@x.com' });
    expect(await res.json()).toEqual({ status: 'already_registered' });
    expect(t.memberships.size).toBe(1);
    expect(t.invites).toHaveLength(1);
    expect(t.links).toEqual([{ email: 'o@x.com', redirectTo: `${BACKOFFICE}/` }]);
  });

  it('rejects a non platform admin with 403 and changes nothing', async () => {
    const t = setup();
    const res = await call(t.handler, { businessId: BIZ_A, email: 'o@x.com' }, 'jwt-someone');
    expect(res.status).toBe(403);
    expect(t.users.size).toBe(0);
    expect(t.memberships.size).toBe(0);
  });

  it('rejects an owner of A inviting into B with 403', async () => {
    const t = setup();
    const res = await call(t.handler, { businessId: BIZ_B, email: 'o@x.com' }, 'jwt-owner-a');
    expect(res.status).toBe(403);
    expect(t.invites).toHaveLength(0);
  });

  it('returns 404 for an unknown business', async () => {
    const t = setup();
    const res = await call(t.handler, {
      businessId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      email: 'o@x.com',
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'business_not_found' });
  });

  it('returns 400 for bad bodies', async () => {
    const t = setup();
    for (const body of [
      { businessId: BIZ_A, email: 'nope' },
      { businessId: 'x', email: 'o@x.com' },
      { businessId: BIZ_A },
      { businessId: BIZ_A, email: 'o@x.com', extra: 1 },
      [],
    ]) {
      expect((await call(t.handler, body)).status).toBe(400);
    }
    expect(t.users.size).toBe(0);
  });

  it('returns 401 without a Bearer token', async () => {
    const t = setup();
    expect((await call(t.handler, { businessId: BIZ_A, email: 'o@x.com' }, null)).status).toBe(401);
  });

  it('handles OPTIONS and rejects GET', async () => {
    const t = setup();
    expect((await call(t.handler, null, null, 'OPTIONS')).status).toBe(204);
    expect((await call(t.handler, null, 'jwt-admin', 'GET')).status).toBe(405);
  });
});
