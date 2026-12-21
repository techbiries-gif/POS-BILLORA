import { describe, expect, it } from 'vitest';
import { createCloudflareDns, createMemoryDns } from './dns.ts';

interface Recorded {
  url: string;
  method: string;
  auth: string | null;
  body: unknown;
}

interface Rec {
  id: string;
  type: string;
  name: string;
  content: string;
}

/** Fake Cloudflare: records every request, keeps records in memory, never touches the network. */
const fakeCloudflare = (initial: Rec[] = []) => {
  const records = [...initial];
  const calls: Recorded[] = [];
  let next = 100;
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, auth: headers.get('Authorization'), body });
    const u = new URL(url);
    const reply = (result: unknown): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify({ success: true, result }), { status: 200 }));
    if (method === 'GET') {
      const type = u.searchParams.get('type');
      const name = u.searchParams.get('name');
      return reply(records.filter((r) => r.type === type && r.name === name));
    }
    if (method === 'POST') {
      const b = body as Omit<Rec, 'id'>;
      next += 1;
      const rec = { id: `rec${next}`, type: b.type, name: b.name, content: b.content };
      records.push(rec);
      return reply(rec);
    }
    const id = u.pathname.split('/').pop() ?? '';
    const idx = records.findIndex((r) => r.id === id);
    if (method === 'PUT') {
      const b = body as Omit<Rec, 'id'>;
      const existing = records[idx];
      if (existing) records[idx] = { ...existing, content: b.content };
      return reply({ id });
    }
    if (method === 'DELETE') {
      if (idx >= 0) records.splice(idx, 1);
      return reply({ id });
    }
    return Promise.resolve(new Response('{}', { status: 405 }));
  };
  return { fetchFn, calls, records };
};

const BASE = 'https://api.cloudflare.com/client/v4/zones/zone1/dns_records';

describe('createMemoryDns', () => {
  it('upserts A and keeps several TXT values per name', async () => {
    const dns = createMemoryDns();
    await dns.upsertA('h-1.hub.x', '10.0.0.5');
    await dns.upsertA('h-1.hub.x', '10.0.0.6');
    await dns.upsertTxt('_acme-challenge.h-1.hub.x', 'v1');
    await dns.upsertTxt('_acme-challenge.h-1.hub.x', 'v2');
    await dns.upsertTxt('_acme-challenge.h-1.hub.x', 'v2');
    expect(dns.a.get('h-1.hub.x')).toEqual({ ip: '10.0.0.6', ttl: 300 });
    expect([...(dns.txt.get('_acme-challenge.h-1.hub.x') ?? [])]).toEqual(['v1', 'v2']);
    await dns.deleteTxt('_acme-challenge.h-1.hub.x', 'v1');
    expect([...(dns.txt.get('_acme-challenge.h-1.hub.x') ?? [])]).toEqual(['v2']);
    await dns.deleteTxt('_acme-challenge.h-1.hub.x', 'v2');
    expect(dns.txt.has('_acme-challenge.h-1.hub.x')).toBe(false);
  });
});

describe('createCloudflareDns', () => {
  it('upsertA creates a new record with ttl 300 and proxied false', async () => {
    const cf = fakeCloudflare();
    const dns = createCloudflareDns({ apiToken: 'tok', zoneId: 'zone1', fetch: cf.fetchFn });
    await dns.upsertA('h-1.hub.x', '192.168.1.10');
    expect(cf.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(cf.calls[0]?.url).toBe(`${BASE}?type=A&name=h-1.hub.x`);
    expect(cf.calls[1]?.url).toBe(BASE);
    expect(cf.calls[1]?.body).toEqual({
      type: 'A',
      name: 'h-1.hub.x',
      content: '192.168.1.10',
      ttl: 300,
      proxied: false,
    });
    expect(cf.calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('upsertA updates an existing record with PUT', async () => {
    const cf = fakeCloudflare([{ id: 'r1', type: 'A', name: 'h-1.hub.x', content: '10.0.0.1' }]);
    const dns = createCloudflareDns({ apiToken: 'tok', zoneId: 'zone1', fetch: cf.fetchFn });
    await dns.upsertA('h-1.hub.x', '10.0.0.2');
    expect(cf.calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    expect(cf.calls[1]?.url).toBe(`${BASE}/r1`);
    expect(cf.calls[1]?.body).toEqual({
      type: 'A',
      name: 'h-1.hub.x',
      content: '10.0.0.2',
      ttl: 300,
      proxied: false,
    });
    expect(cf.records).toHaveLength(1);
  });

  it('upsertTxt posts a new value with ttl 60 and skips one already there (quoted or not)', async () => {
    const name = '_acme-challenge.h-1.hub.x';
    const cf = fakeCloudflare([{ id: 'r1', type: 'TXT', name, content: '"abc"' }]);
    const dns = createCloudflareDns({ apiToken: 'tok', zoneId: 'zone1', fetch: cf.fetchFn });
    await dns.upsertTxt(name, 'abc');
    expect(cf.calls.map((c) => c.method)).toEqual(['GET']);
    await dns.upsertTxt(name, 'def');
    expect(cf.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'POST']);
    expect(cf.calls[1]?.url).toBe(`${BASE}?type=TXT&name=${name}`);
    expect(cf.calls[2]?.body).toEqual({ type: 'TXT', name, content: 'def', ttl: 60 });
    expect(cf.records.map((r) => r.content)).toEqual(['"abc"', 'def']);
  });

  it('deleteTxt deletes only the matching record id', async () => {
    const name = '_acme-challenge.h-1.hub.x';
    const cf = fakeCloudflare([
      { id: 'r1', type: 'TXT', name, content: '"abc"' },
      { id: 'r2', type: 'TXT', name, content: '"def"' },
    ]);
    const dns = createCloudflareDns({ apiToken: 'tok', zoneId: 'zone1', fetch: cf.fetchFn });
    await dns.deleteTxt(name, 'abc');
    const deletes = cf.calls.filter((c) => c.method === 'DELETE');
    expect(deletes.map((c) => c.url)).toEqual([`${BASE}/r1`]);
    expect(cf.records.map((r) => r.id)).toEqual(['r2']);
    await dns.deleteTxt(name, 'nope');
    expect(cf.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('throws when Cloudflare reports failure', async () => {
    const dns = createCloudflareDns({
      apiToken: 'tok',
      zoneId: 'zone1',
      fetch: () => Promise.resolve(new Response('{"success":false}', { status: 403 })),
    });
    await expect(dns.upsertA('h-1.hub.x', '10.0.0.1')).rejects.toThrow(/dns_provider_error/);
  });
});
