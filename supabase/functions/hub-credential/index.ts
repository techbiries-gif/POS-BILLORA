import { createHandler } from './handler.ts';
import { clientIp, createAdminDeps, randomSecret, readEnv } from '../_shared/supabase-admin.ts';

const env = readEnv();

Deno.serve(
  createHandler({
    // Placeholder domain until the real one is decided; hostnames are h-<id>.hub.<domain>.
    config: {
      supabaseUrl: env.supabaseUrl,
      anonKey: env.anonKey,
      hubDomain: Deno.env.get('HUB_DOMAIN') ?? 'pos-base.invalid',
    },
    ...createAdminDeps(env),
    randomSecret,
    clientIp,
  }),
);
