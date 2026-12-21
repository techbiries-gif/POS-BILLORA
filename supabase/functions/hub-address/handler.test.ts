import { describe, expect, it } from 'vitest';
import { createMemoryDns } from '../_shared/dns.ts';
import { createHandler, type Deps } from './handler.ts';

const HOST_1 = 'h-aaaa1111.hub.example.invalid';
const HOST_2 = 'h-bbbb2222.hub.example.invalid';
const VALUE_1 = 'A'.repeat(43);
const VALUE_2 = 'b-_'.repeat(14) + 'bb'; // 44 chars -> trimmed below
const V2 = VALUE_2.slice(0, 43);

/** JWTs: hub-1 and hub-2 are hubs, user-1 is a person. The fake rpc mimics the SQL functions. */
const setup = () => {
  const dns = createMemoryDns();
  const rpcCalls: { jwt: string; fn: string; args: Record<string, unknown> }[] = [];
  const lanIps = new Map<string, string>();
  const hubs: Record<string, { hubId: string; hostname: string }> = {
    'hub-1': { hubId: 'hub-id-1', hostname: HOST_1 },
    'hub-2': { hubId: 'hub-id-2', hostname: HOST_2 },
  };
  const callerRpc: Deps['callerRpc'] = (jwt, fn, args) => {
    rpcCalls.push({ jwt, fn, args });
    const hub = hubs[jwt];
    if (!hub) {
      return Promise.resolve({ data: null, error: { message: 'not_a_hub', code: '42501' } });
    }
    if (fn === 'hub_self') {
      return Promise.resolve({
        data: { hubId: hub.hubId, storeId: 's', businessId: 'b', hostname: hub.hostname },
        error: null,
      });
    }
    if (fn === 'hub_record_lan_ip') {
      lanIps.set(hub.hubId, String(args.p_ip));
      return Promise.resolve({ data: null, error: null });
    }
    return Promise.resolve({ data: null, error: { message: 'unknown', code: 'XX000' } });
  };
  const handler = createHandler({ callerRpc, dns });
  const post = (body: unknown, jwt: string | null = 'hub-1', method = 'POST'): Promise<Response> =>
    handler(
      new Request('https://x.test/hub-address', {
        method,
        headers: jwt === null ? {} : { Authorization: `Bearer ${jwt}` },
        body: method === 'POST' ? JSON.stringify(body) : null,
      }),
    );
  return { dns, post, rpcCalls, lanIps };
};

describe('hub-address handler', () => {
  it('set-lan-ip: hub 1 sets 192.168.1.10 -> A record for its own hostname only', async () => {
    const { dns, post, lanIps } = setup();
    const res = await post({ action: 'set-lan-ip', ip: '192.168.1.10' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, hostname: HOST_1 });
    expect([...dns.a.keys()]).toEqual([HOST_1]);
    expect(dns.a.get(HOST_1)).toEqual({ ip: '192.168.1.10', ttl: 300 });
    expect(lanIps.get('hub-id-1')).toBe('192.168.1.10');
  });

  it('set-lan-ip: accepts the three RFC 1918 ranges, rejects everything else', async () => {
    const { post, dns } = setup();
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.0.1']) {
      expect((await post({ action: 'set-lan-ip', ip })).status).toBe(200);
    }
    const before = dns.a.get(HOST_1);
    for (const ip of [
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '192.169.0.1',
      '11.0.0.1',
      '127.0.0.1',
      'fd00::1',
      '192.168.1',
      '192.168.1.256',
      '192.168.01.1',
      '192.168.1.1/24',
      '',
    ]) {
      const res = await post({ action: 'set-lan-ip', ip });
      expect(res.status, ip).toBe(400);
      expect(await res.json()).toEqual({ error: 'ip_not_private' });
    }
    expect(dns.a.get(HOST_1)).toEqual(before);
  });

  it('set-lan-ip with a non-string ip is bad_request', async () => {
    const { post } = setup();
    expect((await post({ action: 'set-lan-ip', ip: 5 })).status).toBe(400);
  });

  it('public ip never reaches DNS or the database', async () => {
    const { post, dns, rpcCalls } = setup();
    await post({ action: 'set-lan-ip', ip: '8.8.8.8' });
    expect(dns.a.size).toBe(0);
    expect(rpcCalls.some((c) => c.fn === 'hub_record_lan_ip')).toBe(false);
  });

  it('a request carrying any hostname/name/other key is rejected (no hostname parameter exists)', async () => {
    const { post, dns } = setup();
    for (const extra of [{ hostname: HOST_2 }, { name: HOST_2 }, { host: HOST_2 }, { x: 1 }]) {
      const a = await post({ action: 'set-lan-ip', ip: '192.168.1.10', ...extra });
      expect(a.status).toBe(400);
      expect(await a.json()).toEqual({ error: 'bad_request' });
      const b = await post({ action: 'set-acme-txt', value: VALUE_1, ...extra });
      expect(b.status).toBe(400);
      const c = await post({ action: 'clear-acme-txt', value: VALUE_1, ...extra });
      expect(c.status).toBe(400);
    }
    expect(dns.a.size).toBe(0);
    expect(dns.txt.size).toBe(0);
  });

  it('wrong key for the action is rejected (value on set-lan-ip, ip on set-acme-txt)', async () => {
    const { post } = setup();
    expect((await post({ action: 'set-lan-ip', value: VALUE_1 })).status).toBe(400);
    expect((await post({ action: 'set-acme-txt', ip: '192.168.1.10' })).status).toBe(400);
    expect((await post({ action: 'nope' })).status).toBe(400);
  });

  it('hub 1 can only write under its own hostname; hub 2 under its own', async () => {
    const { post, dns } = setup();
    await post({ action: 'set-acme-txt', value: VALUE_1 }, 'hub-1');
    await post({ action: 'set-acme-txt', value: V2 }, 'hub-2');
    expect([...dns.txt.keys()].sort()).toEqual([
      `_acme-challenge.${HOST_1}`,
      `_acme-challenge.${HOST_2}`,
    ]);
    expect([...(dns.txt.get(`_acme-challenge.${HOST_1}`) ?? [])]).toEqual([VALUE_1]);
    expect([...(dns.txt.get(`_acme-challenge.${HOST_2}`) ?? [])]).toEqual([V2]);
  });

  it('set-acme-txt keeps other values (wildcard + apex) and clear removes only the given one', async () => {
    const { post, dns } = setup();
    const name = `_acme-challenge.${HOST_1}`;
    expect((await post({ action: 'set-acme-txt', value: VALUE_1 })).status).toBe(200);
    expect((await post({ action: 'set-acme-txt', value: V2 })).status).toBe(200);
    expect([...(dns.txt.get(name) ?? [])]).toEqual([VALUE_1, V2]);
    const res = await post({ action: 'clear-acme-txt', value: VALUE_1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, hostname: HOST_1 });
    expect([...(dns.txt.get(name) ?? [])]).toEqual([V2]);
  });

  it('rejects TXT values that are not 43-char base64url', async () => {
    const { post, dns } = setup();
    for (const value of [
      '',
      'short',
      'A'.repeat(44),
      `${'A'.repeat(42)}=`,
      `${'A'.repeat(42)} `,
      7,
    ]) {
      for (const action of ['set-acme-txt', 'clear-acme-txt']) {
        const res = await post({ action, value });
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'bad_value' });
      }
    }
    expect(dns.txt.size).toBe(0);
  });

  it('a user JWT (rpc says not_a_hub 42501) -> 403 and DNS untouched', async () => {
    const { post, dns } = setup();
    for (const body of [
      { action: 'set-lan-ip', ip: '192.168.1.10' },
      { action: 'set-acme-txt', value: VALUE_1 },
      { action: 'clear-acme-txt', value: VALUE_1 },
    ]) {
      const res = await post(body, 'user-1');
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
    }
    expect(dns.a.size).toBe(0);
    expect(dns.txt.size).toBe(0);
  });

  it('missing Bearer -> 401', async () => {
    const { post } = setup();
    expect((await post({ action: 'set-lan-ip', ip: '192.168.1.10' }, null)).status).toBe(401);
  });

  it('OPTIONS -> 204, GET -> 405, invalid JSON -> 400', async () => {
    const { post } = setup();
    expect((await post(null, null, 'OPTIONS')).status).toBe(204);
    expect((await post(null, 'hub-1', 'GET')).status).toBe(405);
    const handler = createHandler({
      callerRpc: () => Promise.resolve({ data: null, error: null }),
      dns: createMemoryDns(),
    });
    const bad = await handler(
      new Request('https://x.test', {
        method: 'POST',
        headers: { Authorization: 'Bearer hub-1' },
        body: '{nope',
      }),
    );
    expect(bad.status).toBe(400);
  });

  it('DNS provider failure -> 502 and the LAN ip is not recorded', async () => {
    const dns = createMemoryDns();
    const failing = { ...dns, upsertA: () => Promise.reject(new Error('boom')) };
    const calls: string[] = [];
    const handler = createHandler({
      dns: failing,
      callerRpc: (_jwt, fn) => {
        calls.push(fn);
        return Promise.resolve({
          data: fn === 'hub_self' ? { hostname: HOST_1 } : null,
          error: null,
        });
      },
    });
    const res = await handler(
      new Request('https://x.test', {
        method: 'POST',
        headers: { Authorization: 'Bearer hub-1' },
        body: JSON.stringify({ action: 'set-lan-ip', ip: '10.0.0.2' }),
      }),
    );
    expect(res.status).toBe(502);
    expect(calls).toEqual(['hub_self']);
  });
});
