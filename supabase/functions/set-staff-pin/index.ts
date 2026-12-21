import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHandler } from './handler.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

Deno.serve(
  createHandler({
    // Authorization is decided in SQL (public.can_set_staff_pin) under the caller's own JWT.
    canSetPin: async (jwt, staffId) => {
      const client = createClient(url, anonKey, {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false },
      });
      const { data, error } = await client.rpc('can_set_staff_pin', { p_staff: staffId });
      if (error) throw new Error(error.message);
      return data === true;
    },
    writePinHash: async (staffId, hash) => {
      const client = createClient(url, serviceKey, { auth: { persistSession: false } });
      const { error } = await client.rpc('set_staff_pin_hash', { p_staff: staffId, p_hash: hash });
      if (error) throw new Error(error.message);
    },
    randomSalt: () => crypto.getRandomValues(new Uint8Array(16)),
  }),
);
