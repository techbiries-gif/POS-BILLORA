import { createHandler } from './handler.ts';
import { createAdminDeps, readEnv } from '../_shared/supabase-admin.ts';

const env = readEnv();
const { callerRpc, serviceRpc, admin } = createAdminDeps(env);

Deno.serve(
  createHandler({
    config: {
      backofficeUrl: (Deno.env.get('BACKOFFICE_URL') ?? 'http://localhost:5174').replace(
        /\/+$/,
        '',
      ),
    },
    callerRpc,
    serviceRpc,
    admin: { inviteUserByEmail: admin.inviteUserByEmail, sendMagicLink: admin.sendMagicLink },
  }),
);
