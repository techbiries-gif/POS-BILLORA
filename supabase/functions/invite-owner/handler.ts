import { corsHeaders, json } from '../_shared/cors.ts';

export interface RpcResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

export interface Deps {
  config: { backofficeUrl: string };
  /** Calls a database function with the CALLER's JWT, so role checks decide. */
  callerRpc(jwt: string, fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  /** Calls a database function with the service role. */
  serviceRpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
  admin: {
    inviteUserByEmail(email: string, redirectTo: string): Promise<{ id: string }>;
    sendMagicLink(email: string, redirectTo: string): Promise<void>;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
      return json(400, { error: 'bad_request' });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return json(400, { error: 'bad_request' });
    }
    const body = parsed as Record<string, unknown>;
    const keys = Object.keys(body).sort().join(',');
    const businessId = body.businessId;
    const rawEmail = body.email;
    if (
      keys !== 'businessId,email' ||
      typeof businessId !== 'string' ||
      !UUID.test(businessId) ||
      typeof rawEmail !== 'string'
    ) {
      return json(400, { error: 'bad_request' });
    }
    const email = rawEmail.trim().toLowerCase();
    if (email.length > 254 || !EMAIL.test(email)) return json(400, { error: 'bad_request' });

    const check = await deps.callerRpc(jwt, 'invite_owner_check', { p_business: businessId });
    if (check.error) {
      if (check.error.code === '42501') return json(403, { error: 'forbidden' });
      if (check.error.code === 'P0002') return json(404, { error: 'business_not_found' });
      return json(502, { error: 'upstream_error' });
    }

    const lookup = await deps.serviceRpc('auth_user_id_by_email', { p_email: email });
    if (lookup.error) return json(502, { error: 'upstream_error' });

    let userId: string;
    let status: 'invited' | 'already_registered';
    try {
      if (typeof lookup.data === 'string' && lookup.data !== '') {
        userId = lookup.data;
        status = 'already_registered';
        await deps.admin.sendMagicLink(email, `${deps.config.backofficeUrl}/`);
      } else {
        status = 'invited';
        userId = (
          await deps.admin.inviteUserByEmail(email, `${deps.config.backofficeUrl}/accept-invite`)
        ).id;
      }
    } catch {
      return json(502, { error: 'upstream_error' });
    }

    const added = await deps.serviceRpc('add_business_owner', {
      p_business: businessId,
      p_user: userId,
    });
    if (added.error) return json(502, { error: 'upstream_error' });
    return json(200, { status });
  };
