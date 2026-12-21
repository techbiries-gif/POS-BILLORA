// DNS provider seam for hub addresses. Only this file knows which DNS host is used (decision U2: Cloudflare),
// so changing provider means changing this file only.
//
// Edge Function env: DNS_API_TOKEN (Cloudflare API token limited to DNS edit on the one zone),
// DNS_ZONE_ID (Cloudflare zone id) and HUB_DOMAIN (hostnames are h-<id>.hub.<HUB_DOMAIN>).
// The real hub domain is still awaited from the user (round 5); until then HUB_DOMAIN defaults to
// the placeholder pos-base.invalid.

export interface DnsProvider {
  /** Creates or updates the single A record at `name`. */
  upsertA(name: string, ip: string): Promise<void>;
  /** Adds `value` to the TXT record set at `name`, keeping other values. */
  upsertTxt(name: string, value: string): Promise<void>;
  /** Removes only `value` from the TXT record set at `name`. */
  deleteTxt(name: string, value: string): Promise<void>;
}

export const A_TTL = 300;
export const TXT_TTL = 60;

export interface MemoryDns extends DnsProvider {
  a: Map<string, { ip: string; ttl: number }>;
  txt: Map<string, Set<string>>;
}

/** In-memory fake for tests. */
export const createMemoryDns = (): MemoryDns => {
  const a = new Map<string, { ip: string; ttl: number }>();
  const txt = new Map<string, Set<string>>();
  return {
    a,
    txt,
    upsertA: (name, ip) => {
      a.set(name, { ip, ttl: A_TTL });
      return Promise.resolve();
    },
    upsertTxt: (name, value) => {
      const set = txt.get(name) ?? new Set<string>();
      set.add(value);
      txt.set(name, set);
      return Promise.resolve();
    },
    deleteTxt: (name, value) => {
      const set = txt.get(name);
      if (set) {
        set.delete(value);
        if (set.size === 0) txt.delete(name);
      }
      return Promise.resolve();
    },
  };
};

type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface CloudflareRecord {
  id: string;
  content: string;
}

/** Cloudflare v4 REST API. A records are never proxied: the hub lives on the LAN. */
export const createCloudflareDns = (opts: {
  apiToken: string;
  zoneId: string;
  fetch?: FetchFn;
}): DnsProvider => {
  const doFetch: FetchFn = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const base = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(opts.zoneId)}/dns_records`;

  const call = async (method: string, url: string, body?: unknown): Promise<unknown> => {
    const res = await doFetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${opts.apiToken}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    const ok =
      res.ok &&
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { success?: unknown }).success === true;
    if (!ok) throw new Error(`dns_provider_error: ${method} ${res.status}`);
    return (parsed as { result?: unknown }).result;
  };

  const list = async (type: 'A' | 'TXT', name: string): Promise<CloudflareRecord[]> => {
    const result = await call('GET', `${base}?type=${type}&name=${encodeURIComponent(name)}`);
    if (!Array.isArray(result)) return [];
    return result.flatMap((r: unknown) => {
      if (typeof r !== 'object' || r === null) return [];
      const { id, content } = r as { id?: unknown; content?: unknown };
      return typeof id === 'string' && typeof content === 'string' ? [{ id, content }] : [];
    });
  };

  // Cloudflare stores and returns TXT content wrapped in quotes.
  const unquote = (s: string): string => (/^".*"$/s.test(s) ? s.slice(1, -1) : s);

  return {
    upsertA: async (name, ip) => {
      const record = { type: 'A', name, content: ip, ttl: A_TTL, proxied: false };
      const existing = (await list('A', name))[0];
      if (existing) await call('PUT', `${base}/${existing.id}`, record);
      else await call('POST', base, record);
    },
    upsertTxt: async (name, value) => {
      const existing = await list('TXT', name);
      if (existing.some((r) => unquote(r.content) === value)) return;
      await call('POST', base, { type: 'TXT', name, content: value, ttl: TXT_TTL });
    },
    deleteTxt: async (name, value) => {
      const existing = await list('TXT', name);
      for (const r of existing) {
        if (unquote(r.content) === value) await call('DELETE', `${base}/${r.id}`);
      }
    },
  };
};
