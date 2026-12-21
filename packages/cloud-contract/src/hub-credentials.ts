import { z } from 'zod';

/** What `provision_hub` hands to a hub installer; stored in the hub's secret file. */
export const HubCredentialsSchema = z
  .object({
    supabaseUrl: z.string().url(),
    anonKey: z.string().min(1),
    hubId: z.string().min(1),
    storeId: z.string().min(1),
    businessId: z.string().min(1),
    hubEmail: z.string().min(1),
    secret: z.string().min(1),
    hostname: z.string().min(1),
  })
  .strict();

export interface HubCredentials {
  supabaseUrl: string;
  anonKey: string;
  hubId: string;
  storeId: string;
  businessId: string;
  hubEmail: string;
  secret: string;
  hostname: string;
}
