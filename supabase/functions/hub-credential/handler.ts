import { corsHeaders, json } from '../_shared/cors.ts';

export interface RpcResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

export interface Deps {
  config: { supabaseUrl: string; anonKey: string; hubDomain: string };
  /** Calls a database function with the CALLER's JWT, so role checks and RLS decide. */
  callerRpc(jwt: string, fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  /** Calls a database function with the service role. */
  serviceRpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  admin: {
    createUser(input: {
      email: string;
      password: string;
      appMetadata: Record<string, unknown>;
    }): Promise<{ id: string }>;
    deleteUser(id: string): Promise<void>;
    banUser(id: string): Promise<void>;
  };
  /** 32 random bytes, base64url. */
  randomSecret(): string;
  clientIp(req: Request): string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Maps an RPC error to a response; null means "no error". */
const rpcFailure = (error: RpcResult['error']): Response | null => {
  if (!error) return null;
  if (error.code === '42501') return json(403, { error: 'forbidden' });
  if (error.code === 'P0002') return json(404, { error: 'not_found' });
  return json(502, { error: 'upstream_error' });
};

const isNotFound = (e: unknown): boolean => e instanceof Error && /not.?found/i.test(e.message);

export const createHandler =
  (deps: Deps) =>
  async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

    let parsed: unknown;
    try {
      parsed = await req.json();
    } catch {
      return json(400, { error: 'bad_request' });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return json(400, { error: 'bad_request' });
    }
    const body = parsed as Record<string, unknown>;

    if (body.action === 'claim') return claim(deps, req, body);

    if (body.action !== 'issue-claim-code' && body.action !== 'revoke') {
      return json(400, { error: 'bad_request' });
    }
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') ?? '');
    const jwt = match?.[1];
    if (!jwt) return json(401, { error: 'unauthorized' });
    const storeId = body.storeId;
    if (typeof storeId !== 'string' || !UUID.test(storeId))
      return json(400, { error: 'bad_request' });

    return body.action === 'issue-claim-code'
      ? issueClaimCode(deps, jwt, storeId)
      : revoke(deps, jwt, storeId);
  };

const issueClaimCode = async (deps: Deps, jwt: string, storeId: string): Promise<Response> => {
  const res = await deps.callerRpc(jwt, 'hub_issue_claim_code', {
    p_store: storeId,
    p_hub_domain: deps.config.hubDomain,
  });
  const failure = rpcFailure(res.error);
  if (failure) return failure;
  const out = asRecord(res.data);
  return json(200, { claimCode: str(out.claimCode), hostname: str(out.hostname) });
};

const revoke = async (deps: Deps, jwt: string, storeId: string): Promise<Response> => {
  const res = await deps.callerRpc(jwt, 'hub_revoke', { p_store: storeId });
  const failure = rpcFailure(res.error);
  if (failure) return failure;
  const authUserId = asRecord(res.data).authUserId;
  if (typeof authUserId === 'string' && authUserId !== '') await deps.admin.banUser(authUserId);
  return json(200, { ok: true });
};

const claim = async (
  deps: Deps,
  req: Request,
  body: Record<string, unknown>,
): Promise<Response> => {
  const code = body.claimCode;
  if (typeof code !== 'string' || code === '' || code.length > 64)
    return json(400, { error: 'bad_request' });

  const res = await deps.serviceRpc('hub_claim', { p_code: code, p_ip: deps.clientIp(req) });
  if (res.error) return json(502, { error: 'upstream_error' });
  const out = asRecord(res.data);
  if (out.status === 'rate_limited') return json(429, { error: 'rate_limited' });
  if (out.status !== 'ok') return json(403, { error: 'invalid_code' });

  const hubId = str(out.hubId);
  const storeId = str(out.storeId);
  const businessId = str(out.businessId);
  const previous = out.previousAuthUserId;

  // Replacing: deleting the old auth user removes its sessions and refresh tokens, and the database
  // refuses its still-unexpired access token because hubs.auth_user_id no longer matches.
  if (typeof previous === 'string' && previous !== '') {
    try {
      await deps.admin.deleteUser(previous);
    } catch (e) {
      if (!isNotFound(e)) return json(502, { error: 'upstream_error' });
    }
  }

  const secret = deps.randomSecret();
  const hubEmail = `hub-${hubId}@hubs.pos-base.invalid`;
  let created: { id: string };
  try {
    created = await deps.admin.createUser({
      email: hubEmail,
      password: secret,
      appMetadata: { kind: 'hub', hub_id: hubId, store_id: storeId, business_id: businessId },
    });
  } catch {
    return json(502, { error: 'upstream_error' });
  }
  const set = await deps.serviceRpc('hub_set_auth_user', { p_hub: hubId, p_user: created.id });
  if (set.error) {
    try {
      await deps.admin.deleteUser(created.id);
    } catch {
      // best effort; the admin issues a new code
    }
    return json(502, { error: 'upstream_error' });
  }

  return json(200, {
    supabaseUrl: deps.config.supabaseUrl,
    anonKey: deps.config.anonKey,
    hubId,
    storeId,
    businessId,
    hubEmail,
    secret,
    hostname: str(out.hostname),
  });
};
