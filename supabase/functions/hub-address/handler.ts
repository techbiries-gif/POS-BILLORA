import { corsHeaders, json } from '../_shared/cors.ts';
import type { DnsProvider } from '../_shared/dns.ts';

export interface RpcResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

export interface Deps {
  /** Calls a database function with the CALLER's JWT, so role checks and RLS decide. */
  callerRpc(jwt: string, fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  dns: DnsProvider;
}

const ACME_VALUE = /^[A-Za-z0-9_-]{43}$/;

/** Dotted-quad IPv4 (no leading zeros) inside 10/8, 172.16/12 or 192.168/16. */
export const isPrivateIpv4 = (ip: string): boolean => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const parts = m.slice(1).map((p) => ({ p, n: Number(p) }));
  if (parts.some(({ p, n }) => n > 255 || (p.length > 1 && p.startsWith('0')))) return false;
  const a = parts[0]?.n ?? -1;
  const b = parts[1]?.n ?? -1;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};

const bad = (): Response => json(400, { error: 'bad_request' });

export const createHandler =
  (deps: Deps) =>
  async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') ?? '');
    const jwt = match?.[1];
    if (!jwt) return json(401, { error: 'unauthorized' });

    let parsed: unknown;
    try {
      parsed = await req.json();
    } catch {
      return bad();
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return bad();
    const body = parsed as Record<string, unknown>;
    // The request never names a hostname: exactly { action, ip } or { action, value }, nothing else.
    const keys = Object.keys(body).sort().join(',');
    const action = body.action;
    const shapeOk =
      (action === 'set-lan-ip' && keys === 'action,ip') ||
      ((action === 'set-acme-txt' || action === 'clear-acme-txt') && keys === 'action,value');
    if (!shapeOk) return bad();

    if (action === 'set-lan-ip') {
      const ip = body.ip;
      if (typeof ip !== 'string') return bad();
      if (!isPrivateIpv4(ip)) return json(400, { error: 'ip_not_private' });
    } else if (typeof body.value !== 'string' || !ACME_VALUE.test(body.value)) {
      return json(400, { error: 'bad_value' });
    }

    const self = await deps.callerRpc(jwt, 'hub_self', {});
    if (self.error) {
      return self.error.code === '42501'
        ? json(403, { error: 'forbidden' })
        : json(502, { error: 'upstream_error' });
    }
    const hostname = (self.data as { hostname?: unknown } | null)?.hostname;
    if (typeof hostname !== 'string' || hostname === '')
      return json(502, { error: 'upstream_error' });

    try {
      if (action === 'set-lan-ip') {
        const ip = body.ip as string;
        await deps.dns.upsertA(hostname, ip);
        const rec = await deps.callerRpc(jwt, 'hub_record_lan_ip', { p_ip: ip });
        if (rec.error) {
          return rec.error.code === '42501'
            ? json(403, { error: 'forbidden' })
            : rec.error.code === 'P0001'
              ? json(400, { error: 'ip_not_private' })
              : json(502, { error: 'upstream_error' });
        }
      } else if (action === 'set-acme-txt') {
        await deps.dns.upsertTxt(`_acme-challenge.${hostname}`, body.value as string);
      } else {
        await deps.dns.deleteTxt(`_acme-challenge.${hostname}`, body.value as string);
      }
    } catch {
      return json(502, { error: 'upstream_error' });
    }
    return json(200, { ok: true, hostname });
  };
