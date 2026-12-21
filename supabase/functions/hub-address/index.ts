import { createHandler } from './handler.ts';
import { createCloudflareDns } from '../_shared/dns.ts';
import { createAdminDeps, readEnv } from '../_shared/supabase-admin.ts';

// Env: DNS_API_TOKEN, DNS_ZONE_ID (Cloudflare). HUB_DOMAIN is used when a hub is claimed (hub-credential);
// the real domain is still awaited from the user, hostnames already carry it.
Deno.serve(
  createHandler({
    callerRpc: createAdminDeps(readEnv()).callerRpc,
    dns: createCloudflareDns({
      apiToken: Deno.env.get('DNS_API_TOKEN') ?? '',
      zoneId: Deno.env.get('DNS_ZONE_ID') ?? '',
    }),
  }),
);
