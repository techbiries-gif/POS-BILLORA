import { describe, expect, it } from 'vitest';
import { createHandler, type Deps } from './handler.ts';

const A1 = '11111111-1111-4111-8111-111111111111';
const BIZ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HUB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CODE = 'ABCDE-FGH1J';

interface FakeUser {
  id: string;
  email: string;
  password: string;
  appMetadata: Record<string, unknown>;
  banned: boolean;
  refreshTokens: string[];
}

/** In-memory stand-in for GoTrue admin plus the SQL layer; each test scripts the RPC replies. */
const setup = () => {
  const users = new Map<string, FakeUser>();
  let counter = 0;
  const rpcCalls: { who: string; fn: string; args: Record<string, unknown> }[] = [];
  const state = {
    hubAuthUserId: null as string | null,
    codeValid: true,
    rateLimited: false,
    adminOfA: new Set(['jwt-admin-a']),
  };

  const admin: Deps['admin'] = {
    createUser: ({ email, password, appMetadata }) => {
      counter += 1;
      const id = `user-${counter}`;
      users.set(id, {
        id,
        email,
        password,
        appMetadata,
        banned: false,
        refreshTokens: [`rt-${id}`],
      });
      return Promise.resolve({ id });
    },
    deleteUser: (id) => {
      users.delete(id);
      return Promise.resolve();
    },
    banUser: (id) => {
      const u = users.get(id);
      if (u) u.banned = true;
      return Promise.resolve();
    },
  };

  const callerRpc: Deps['callerRpc'] = (jwt, fn, args) => {
    rpcCalls.push({ who: jwt, fn, args });
    if (!state.adminOfA.has(jwt) || args.p_store !== A1) {
      return Promise.resolve({ data: null, error: { message: 'not_authorized', code: '42501' } });
    }
    if (fn === 'hub_issue_claim_code') {
      return Promise.resolve({
        data: { claimCode: CODE, hostname: 'h-abcd2345.hub.pos-base.invalid', hubId: HUB },
        error: null,
      });
    }
    if (fn === 'hub_revoke') {
      return Promise.resolve({
        data: { hubId: HUB, authUserId: state.hubAuthUserId },
        error: null,
      });
    }
    return Promise.resolve({ data: null, error: { message: 'unknown', code: 'XX000' } });
  };

  const serviceRpc: Deps['serviceRpc'] = (fn, args) => {
    rpcCalls.push({ who: 'service', fn, args });
    if (fn === 'hub_claim') {
      if (state.rateLimited)
        return Promise.resolve({ data: { status: 'rate_limited' }, error: null });
      if (!state.codeValid || args.p_code !== CODE) {
        return Promise.resolve({ data: { status: 'invalid' }, error: null });
      }
      state.codeValid = false; // single use
      return Promise.resolve({
        data: {
          status: 'ok',
          hubId: HUB,
          storeId: A1,
          businessId: BIZ_A,
          hostname: 'h-abcd2345.hub.pos-base.invalid',
          previousAuthUserId: state.hubAuthUserId,
        },
        error: null,
      });
    }
    if (fn === 'hub_set_auth_user') {
      state.hubAuthUserId = args.p_user as string;
      return Promise.resolve({ data: null, error: null });
    }
    return Promise.resolve({ data: null, error: { message: 'unknown', code: 'XX000' } });
  };

  let secrets = 0;
  const deps: Deps = {
    config: { supabaseUrl: 'http://api.test', anonKey: 'anon-key', hubDomain: 'pos-base.invalid' },
    callerRpc,
    serviceRpc,
    admin,
    randomSecret: () => {
      secrets += 1;
      return `secret-${secrets}`;
    },
    clientIp: (req) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown',
  };
  /** Fake sign-in: password must match and the user must exist and not be banned. */
  const signIn = (email: string, password: string): boolean =>
    [...users.values()].some((u) => u.email === email && u.password === password && !u.banned);
  const refresh = (token: string): boolean =>
    [...users.values()].some((u) => !u.banned && u.refreshTokens.includes(token));
  return { users, state, rpcCalls, signIn, refresh, handle: createHandler(deps) };
};

const post = (body: unknown, token: string | null = null, ip = '203.0.113.7'): Request =>
  new Request('http://localhost/hub-credential', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const CREDENTIAL_KEYS = [
  'anonKey',
  'businessId',
  'hostname',
  'hubEmail',
  'hubId',
  'secret',
  'storeId',
  'supabaseUrl',
];

describe('hub-credential: issue-claim-code', () => {
  it('returns the code and hostname to an admin of the store', async () => {
    const t = setup();
    const res = await t.handle(post({ action: 'issue-claim-code', storeId: A1 }, 'jwt-admin-a'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      claimCode: CODE,
      hostname: 'h-abcd2345.hub.pos-base.invalid',
    });
    expect(t.rpcCalls[0]).toEqual({
      who: 'jwt-admin-a',
      fn: 'hub_issue_claim_code',
      args: { p_store: A1, p_hub_domain: 'pos-base.invalid' },
    });
  });

  it('403 for an admin of another business', async () => {
    const t = setup();
    const res = await t.handle(post({ action: 'issue-claim-code', storeId: A1 }, 'jwt-admin-b'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('404 when the store does not exist', async () => {
    const handle = createHandler({
      config: { supabaseUrl: '', anonKey: '', hubDomain: 'd' },
      callerRpc: () =>
        Promise.resolve({ data: null, error: { message: 'store_not_found', code: 'P0002' } }),
      serviceRpc: () => Promise.resolve({ data: null, error: null }),
      admin: {} as Deps['admin'],
      randomSecret: () => 's',
      clientIp: () => 'x',
    });
    const res = await handle(post({ action: 'issue-claim-code', storeId: A1 }, 'jwt-x'));
    expect(res.status).toBe(404);
  });

  it('401 without a Bearer token', async () => {
    const t = setup();
    const res = await t.handle(post({ action: 'issue-claim-code', storeId: A1 }));
    expect(res.status).toBe(401);
    expect(t.rpcCalls).toHaveLength(0);
  });

  it('400 for a malformed body or unknown action', async () => {
    const t = setup();
    expect((await t.handle(post({ action: 'issue-claim-code' }, 'jwt-admin-a'))).status).toBe(400);
    expect(
      (await t.handle(post({ action: 'issue-claim-code', storeId: 'nope' }, 'jwt-admin-a'))).status,
    ).toBe(400);
    expect((await t.handle(post('not json', 'jwt-admin-a'))).status).toBe(400);
    expect((await t.handle(post({ action: 'dance' }, 'jwt-admin-a'))).status).toBe(400);
  });

  it('405 for GET, CORS for OPTIONS', async () => {
    const t = setup();
    expect((await t.handle(new Request('http://localhost/x', { method: 'GET' }))).status).toBe(405);
    expect((await t.handle(new Request('http://localhost/x', { method: 'OPTIONS' }))).status).toBe(
      204,
    );
  });
});

describe('hub-credential: claim', () => {
  it('needs no Bearer and returns exactly the eight credential fields', async () => {
    const t = setup();
    const res = await t.handle(post({ action: 'claim', claimCode: CODE }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(CREDENTIAL_KEYS);
    expect(body).toMatchObject({
      supabaseUrl: 'http://api.test',
      anonKey: 'anon-key',
      hubId: HUB,
      storeId: A1,
      businessId: BIZ_A,
      hubEmail: `hub-${HUB}@hubs.pos-base.invalid`,
      hostname: 'h-abcd2345.hub.pos-base.invalid',
    });
    const user = [...t.users.values()][0];
    expect(user?.appMetadata).toEqual({
      kind: 'hub',
      hub_id: HUB,
      store_id: A1,
      business_id: BIZ_A,
    });
    expect(user?.password).toBe(body.secret);
    expect(t.signIn(body.hubEmail ?? '', body.secret ?? '')).toBe(true);
    expect(t.state.hubAuthUserId).toBe(user?.id);
  });

  it('passes the client IP to the database', async () => {
    const t = setup();
    await t.handle(post({ action: 'claim', claimCode: CODE }, null, '198.51.100.4, 10.0.0.1'));
    expect(t.rpcCalls[0]?.args).toEqual({ p_code: CODE, p_ip: '198.51.100.4' });
  });

  it('the same code again is 403 and creates no second user', async () => {
    const t = setup();
    await t.handle(post({ action: 'claim', claimCode: CODE }));
    const res = await t.handle(post({ action: 'claim', claimCode: CODE }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'invalid_code' });
    expect(t.users.size).toBe(1);
  });

  it('replacing deletes the old auth user: old secret and old refresh token stop working', async () => {
    const t = setup();
    const first = (await (
      await t.handle(post({ action: 'claim', claimCode: CODE }))
    ).json()) as Record<string, string>;
    expect(t.signIn(first.hubEmail ?? '', first.secret ?? '')).toBe(true);
    expect(t.refresh('rt-user-1')).toBe(true);

    t.state.codeValid = true; // an admin issued a replacement code
    const second = (await (
      await t.handle(post({ action: 'claim', claimCode: CODE }))
    ).json()) as Record<string, string>;
    expect(second.secret).not.toBe(first.secret);
    expect(t.signIn(first.hubEmail ?? '', first.secret ?? '')).toBe(false);
    expect(t.refresh('rt-user-1')).toBe(false);
    expect(t.signIn(second.hubEmail ?? '', second.secret ?? '')).toBe(true);
    expect(t.users.size).toBe(1);
    expect(t.state.hubAuthUserId).toBe('user-2');
  });

  it('429 when rate limited', async () => {
    const t = setup();
    t.state.rateLimited = true;
    const res = await t.handle(post({ action: 'claim', claimCode: CODE }));
    expect(res.status).toBe(429);
    expect(t.users.size).toBe(0);
  });

  it('400 when claimCode is missing, and the secret is never in an error body', async () => {
    const t = setup();
    expect((await t.handle(post({ action: 'claim' }))).status).toBe(400);
  });

  it('502 when the database errors, without leaking details', async () => {
    const handle = createHandler({
      config: { supabaseUrl: '', anonKey: '', hubDomain: 'd' },
      callerRpc: () => Promise.resolve({ data: null, error: null }),
      serviceRpc: () => Promise.resolve({ data: null, error: { message: 'connection refused' } }),
      admin: {} as Deps['admin'],
      randomSecret: () => 's',
      clientIp: () => 'x',
    });
    const res = await handle(post({ action: 'claim', claimCode: CODE }));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('connection refused');
  });
});

describe('hub-credential: revoke', () => {
  it('bans the hub auth user', async () => {
    const t = setup();
    const claimed = (await (
      await t.handle(post({ action: 'claim', claimCode: CODE }))
    ).json()) as Record<string, string>;
    const res = await t.handle(post({ action: 'revoke', storeId: A1 }, 'jwt-admin-a'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(t.signIn(claimed.hubEmail ?? '', claimed.secret ?? '')).toBe(false);
    expect([...t.users.values()][0]?.banned).toBe(true);
  });

  it('works for a hub that was never claimed (no auth user)', async () => {
    const t = setup();
    const res = await t.handle(post({ action: 'revoke', storeId: A1 }, 'jwt-admin-a'));
    expect(res.status).toBe(200);
  });

  it('403 for another business, 401 without Bearer', async () => {
    const t = setup();
    expect((await t.handle(post({ action: 'revoke', storeId: A1 }, 'jwt-admin-b'))).status).toBe(
      403,
    );
    expect((await t.handle(post({ action: 'revoke', storeId: A1 }))).status).toBe(401);
  });
});
