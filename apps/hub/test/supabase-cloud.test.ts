import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HubCredentials } from '@pos-base/cloud-contract';
import { CloudAuthRevokedError, CloudRejectedError } from '../src/cloud/client.js';
import { createSupabaseCloud, writeHubSecrets } from '../src/cloud/supabase.js';

const creds: HubCredentials = {
  supabaseUrl: 'https://x.supabase.test',
  anonKey: 'anon',
  hubId: 'h1',
  storeId: 's1',
  businessId: 'b1',
  hubEmail: 'hub@x.invalid',
  secret: 's3cret',
  hostname: 'h.example.com',
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Signs in fine, then answers every other request with `answer`. */
const mk = (
  answer: (url: string, init?: RequestInit) => Response,
): { cloud: ReturnType<typeof createSupabaseCloud>; urls: string[] } => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcloud-'));
  writeHubSecrets(dir, creds);
  const urls: string[] = [];
  const fetchFn = (async (input: string | URL | Request | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url.includes('/auth/v1/token')) {
      return json(200, {
        access_token: 'a',
        refresh_token: 'r',
        token_type: 'bearer',
        expires_in: 3600,
        user: { id: 'u1' },
      });
    }
    return answer(url, init);
  }) as typeof fetch;
  return { cloud: createSupabaseCloud({ dataDir: dir, fetch: fetchFn }), urls };
};

const notAHub = (): Response =>
  json(403, { code: '42501', details: null, hint: null, message: 'not_a_hub' });

describe('supabase cloud: revoked or replaced hub', () => {
  it('treats a 403 not_a_hub RPC answer as credential revoked', async () => {
    const { cloud } = mk(notAHub);
    await expect(cloud.pushEvents([])).rejects.toBeInstanceOf(CloudAuthRevokedError);
    await expect(cloud.pullMaster(0)).rejects.toBeInstanceOf(CloudAuthRevokedError);
    await expect(cloud.tillCursors()).rejects.toBeInstanceOf(CloudAuthRevokedError);
  });

  it('treats a 401 RPC answer the same way', async () => {
    const { cloud } = mk(() => json(401, { message: 'JWT expired', code: 'PGRST301' }));
    await expect(cloud.fetchEvents(0, 10)).rejects.toBeInstanceOf(CloudAuthRevokedError);
  });

  it('keeps an unrelated 403 a plain rejection', async () => {
    const { cloud } = mk(() =>
      json(403, { code: '42501', message: 'permission denied for table' }),
    );
    await expect(cloud.pushEvents([])).rejects.toBeInstanceOf(CloudRejectedError);
  });

  it('treats a 403 from the hub-address function as revoked', async () => {
    const { cloud } = mk(() => json(403, { error: 'forbidden' }));
    await expect(cloud.setLanIp('192.168.1.5')).rejects.toBeInstanceOf(CloudAuthRevokedError);
  });

  it('treats an unknown release channel (P0002) as "no release"', async () => {
    const { cloud } = mk(() =>
      json(404, { code: 'P0002', message: 'release_not_found', details: null, hint: null }),
    );
    expect(await cloud.latestRelease('nope')).toBeNull();
  });

  it('calls the RPCs with the migration argument names', async () => {
    const bodies: Array<{ url: string; body: unknown }> = [];
    const { cloud } = mk((url, init) => {
      bodies.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return json(200, url.includes('hub_fetch_events') ? { events: [], next: null } : []);
    });
    await cloud.fetchEvents(7, 50);
    await cloud.pushEvents([]);
    expect(bodies).toEqual([
      {
        url: expect.stringContaining('/rpc/hub_fetch_events'),
        body: { p_after_cloud_seq: 7, p_limit: 50 },
      },
      { url: expect.stringContaining('/rpc/hub_push_events'), body: { p_events: [] } },
    ]);
  });
});
