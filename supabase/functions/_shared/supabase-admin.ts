import { createClient } from 'npm:@supabase/supabase-js@2';

export interface AdminEnv {
  supabaseUrl: string;
  anonKey: string;
  serviceKey: string;
}

export const readEnv = (): AdminEnv => ({
  supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
  anonKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
});

interface RpcResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

/** Real Supabase-backed building blocks shared by Edge Functions that need the auth admin API. */
export const createAdminDeps = (env: AdminEnv) => {
  const service = createClient(env.supabaseUrl, env.serviceKey, {
    auth: { persistSession: false },
  });

  const callerRpc = async (
    jwt: string,
    fn: string,
    args: Record<string, unknown>,
  ): Promise<RpcResult> => {
    const client = createClient(env.supabaseUrl, env.anonKey, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
      auth: { persistSession: false },
    });
    const { data, error } = await client.rpc(fn, args);
    return { data, error: error ? { message: error.message, code: error.code } : null };
  };

  const serviceRpc = async (fn: string, args: Record<string, unknown>): Promise<RpcResult> => {
    const { data, error } = await service.rpc(fn, args);
    return { data, error: error ? { message: error.message, code: error.code } : null };
  };

  const admin = {
    createUser: async (input: {
      email: string;
      password: string;
      appMetadata: Record<string, unknown>;
    }): Promise<{ id: string }> => {
      const { data, error } = await service.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: true,
        app_metadata: input.appMetadata,
      });
      if (error || !data.user) throw new Error(error?.message ?? 'createUser failed');
      return { id: data.user.id };
    },
    deleteUser: async (id: string): Promise<void> => {
      const { error } = await service.auth.admin.deleteUser(id);
      if (error) throw new Error(error.message);
    },
    banUser: async (id: string): Promise<void> => {
      const { error } = await service.auth.admin.updateUserById(id, { ban_duration: '876000h' });
      if (error) throw new Error(error.message);
    },
    /** Creates the auth user and emails an invite; works with public sign-up disabled. */
    inviteUserByEmail: async (email: string, redirectTo: string): Promise<{ id: string }> => {
      const { data, error } = await service.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error || !data.user) throw new Error(error?.message ?? 'inviteUserByEmail failed');
      return { id: data.user.id };
    },
    /** Emails a sign-in link to an existing user (supabase-js has no admin call for this). */
    sendMagicLink: async (email: string, redirectTo: string): Promise<void> => {
      const { error } = await service.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
      });
      if (error) throw new Error(error.message);
    },
  };

  return { callerRpc, serviceRpc, admin };
};

/** 32 random bytes as base64url (no padding). */
export const randomSecret = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** First x-forwarded-for entry; 'unknown' (one shared bucket) when absent. */
export const clientIp = (req: Request): string => {
  const first = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first ? first : 'unknown';
};
