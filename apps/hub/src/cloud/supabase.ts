import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { JournalEvent } from '@pos-base/core';
import {
  classifyCloudError,
  CloudAuthRevokedError,
  CloudRejectedError,
  type CloudClient,
  type ReleaseInfo,
} from './client.js';
import type { HubCredentials, MasterDataResponse, PushResult } from '@pos-base/cloud-contract';

export interface SupabaseCloudOptions {
  dataDir: string;
  /** Used only by claim(): the hub has no credentials (and no supabaseUrl) before it. */
  bootstrap?: { supabaseUrl: string; anonKey: string };
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function secretsPath(dataDir: string): string {
  return path.join(dataDir, 'secrets', 'hub.json');
}

const CRED_FIELDS = [
  'supabaseUrl',
  'anonKey',
  'hubId',
  'storeId',
  'businessId',
  'hubEmail',
  'secret',
  'hostname',
] as const;

/** Reads secrets/hub.json; refuses if it is readable by group/other. Never logs contents. */
export function readHubSecrets(dataDir: string): HubCredentials {
  const file = secretsPath(dataDir);
  const st = fs.statSync(file);
  if ((st.mode & 0o077) !== 0) {
    throw new Error(
      `${file} must be mode 0600 (found ${(st.mode & 0o777).toString(8)}); refusing to read`,
    );
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<HubCredentials>;
  for (const k of CRED_FIELDS) {
    if (typeof raw[k] !== 'string' || raw[k] === '') {
      throw new Error(`${file}: missing field ${k}`);
    }
  }
  return raw as HubCredentials;
}

export function writeHubSecrets(dataDir: string, creds: HubCredentials): void {
  const file = secretsPath(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(creds, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

interface Result<T> {
  data: T | null;
  error: unknown;
  status?: number;
}

export function createSupabaseCloud(opts: SupabaseCloudOptions): CloudClient {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let state: { sb: SupabaseClient; creds: HubCredentials } | undefined;
  let signedIn = false;

  const getClient = (): { sb: SupabaseClient; creds: HubCredentials } => {
    if (!state) {
      const creds = readHubSecrets(opts.dataDir);
      const sb = createClient(creds.supabaseUrl, creds.anonKey, {
        auth: { persistSession: false, autoRefreshToken: true },
        global: {
          fetch: (input, init) =>
            doFetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
        },
      });
      state = { sb, creds };
    }
    return state;
  };

  const authed = async (): Promise<{ sb: SupabaseClient; creds: HubCredentials }> => {
    const c = getClient();
    if (!signedIn) {
      try {
        const { error } = await c.sb.auth.signInWithPassword({
          email: c.creds.hubEmail,
          password: c.creds.secret,
        });
        if (error) throw error;
      } catch (e) {
        throw classifyCloudError(e);
      }
      signedIn = true;
    }
    return c;
  };

  /** hub-address answers 403 `forbidden` when hub_self raises not_a_hub: a revoked or replaced hub. */
  const invokeAddress =
    (body: Record<string, string>) =>
    async (c: SupabaseClient): Promise<Result<unknown>> => {
      const r = await c.functions.invoke('hub-address', { body });
      if (r.error && (r.error as { context?: { status?: number } }).context?.status === 403) {
        return { data: null, error: { status: 403, message: 'not_a_hub' } };
      }
      return r;
    };

  async function call<T>(
    fn: (c: SupabaseClient, h: HubCredentials) => PromiseLike<Result<T>>,
  ): Promise<T> {
    const c = await authed();
    let res: Result<T>;
    try {
      res = await fn(c.sb, c.creds);
    } catch (e) {
      throw classifyCloudError(e);
    }
    if (res.error) {
      const src = res.error;
      const e = classifyCloudError(
        typeof src === 'object' && src !== null && res.status !== undefined
          ? Object.assign({ status: res.status }, src)
          : src,
      );
      if (e instanceof CloudAuthRevokedError) signedIn = false;
      throw e;
    }
    return res.data as T;
  }

  return {
    async claim(claimCode) {
      if (!opts.bootstrap) throw new Error('claim requires bootstrap supabaseUrl/anonKey');
      let res: Response;
      try {
        res = await doFetch(`${opts.bootstrap.supabaseUrl}/functions/v1/hub-credential`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: opts.bootstrap.anonKey },
          body: JSON.stringify({ action: 'claim', claimCode }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw classifyCloudError(e);
      }
      if (!res.ok) {
        // A bad/expired claim code is a rejection, never "auth revoked".
        const status = res.status === 401 ? 403 : res.status;
        throw classifyCloudError({ status, message: `claim failed (${res.status})` });
      }
      return (await res.json()) as HubCredentials;
    },
    pullMaster: (known) =>
      call<MasterDataResponse>((c) => c.rpc('hub_masterdata', { p_known_version: known })),
    pushEvents: (events) =>
      call<PushResult[]>((c) => c.rpc('hub_push_events', { p_events: events })),
    fetchEvents: (after, limit) =>
      call<{ events: JournalEvent[]; next: number | null }>((c) =>
        c.rpc('hub_fetch_events', { p_after_cloud_seq: after, p_limit: limit }),
      ),
    tillCursors: () =>
      call<Array<{ tillId: string; contiguousSeq: number }>>((c) => c.rpc('hub_till_cursors')),
    reportTills: async (reports) => {
      await call<unknown>((c) => c.rpc('hub_report_tills', { p_reports: reports }));
    },
    async uploadSnapshot(name, file) {
      const bytes = fs.readFileSync(file);
      await call<unknown>(async (c, h) => {
        const r = await c.storage.from('hub-snapshots').upload(`${h.storeId}/${name}`, bytes, {
          upsert: true,
          contentType: 'application/octet-stream',
        });
        return { data: r.data, error: r.error };
      });
    },
    async setLanIp(ip) {
      await call<unknown>(invokeAddress({ action: 'set-lan-ip', ip }));
    },
    async setAcmeTxt(value) {
      await call<unknown>(invokeAddress({ action: 'set-acme-txt', value }));
    },
    async clearAcmeTxt(value) {
      await call<unknown>(invokeAddress({ action: 'clear-acme-txt', value }));
    },
    async latestRelease(channel) {
      try {
        return await call<ReleaseInfo>((c) => c.rpc('hub_latest_release', { p_channel: channel }));
      } catch (e) {
        // The RPC raises P0002 release_not_found for an unknown channel; the hub treats it as "none".
        if (e instanceof CloudRejectedError && /release_not_found|P0002/.test(e.message))
          return null;
        throw e;
      }
    },
    async downloadRelease(p, toFile) {
      const blob = await call<Blob>((c) => c.storage.from('hub-releases').download(p));
      fs.mkdirSync(path.dirname(toFile), { recursive: true });
      fs.writeFileSync(toFile, Buffer.from(await blob.arrayBuffer()));
    },
  };
}
