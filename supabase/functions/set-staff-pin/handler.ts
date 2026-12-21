import { corsHeaders, json } from '../_shared/cors.ts';
import { hashPin } from '../_shared/pin.ts';
import { checkPin } from './pin-rules.ts';

export interface Deps {
  /** Asks the database (with the caller's JWT) whether the caller may set this staff member's PIN. */
  canSetPin(jwt: string, staffId: string): Promise<boolean>;
  /** Writes the hash with the service role. */
  writePinHash(staffId: string, hash: string): Promise<void>;
  randomSalt(): Uint8Array;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const createHandler =
  (deps: Deps) =>
  async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') ?? '');
    const jwt = match?.[1];
    if (!jwt) return json(401, { error: 'unauthorized' });

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'bad_request' });
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return json(400, { error: 'bad_request' });
    }
    const { staffId, pin } = body as { staffId?: unknown; pin?: unknown };
    if (typeof staffId !== 'string' || !UUID.test(staffId) || typeof pin !== 'string') {
      return json(400, { error: 'bad_request' });
    }

    if (!(await deps.canSetPin(jwt, staffId))) return json(403, { error: 'forbidden' });

    const verdict = checkPin(pin);
    if (verdict !== 'ok') return json(400, { error: verdict });

    const hash = await hashPin(pin, deps.randomSalt());
    await deps.writePinHash(staffId, hash);
    return json(200, { ok: true });
  };
