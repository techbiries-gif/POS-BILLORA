import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { classifyCloudError, type CloudClient } from '../cloud/client.js';
import { secretsPath } from '../cloud/supabase.js';
import type { HubCredentials } from '@pos-base/cloud-contract';
import { saveHubSection } from '../config.js';

export interface ClaimLog {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface ClaimOptions {
  configFile: string;
  /** Proves the freshly issued credential works (one sign-in). Throw to abort; nothing is written. */
  signIn: (creds: HubCredentials) => Promise<void>;
  log?: ClaimLog;
}

/** Real sign-in: creates a throwaway Supabase client from the credentials and signs in once. */
export const supabaseSignIn = async (creds: HubCredentials): Promise<void> => {
  const sb = createClient(creds.supabaseUrl, creds.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const { error } = await sb.auth.signInWithPassword({
      email: creds.hubEmail,
      password: creds.secret,
    });
    if (error) throw error;
  } catch (e) {
    throw classifyCloudError(e);
  } finally {
    await sb.auth.signOut().catch(() => undefined);
  }
};

const lookupId = (flag: '-u' | '-g', user: string): number | undefined => {
  try {
    const n = Number(execFileSync('id', [flag, user], { encoding: 'utf8' }).trim());
    return Number.isInteger(n) ? n : undefined;
  } catch {
    return undefined;
  }
};

/** Atomic write (temp file at 0600, then rename); chowns to `poshub` only when running as root. */
const writeSecretsAtomic = (dataDir: string, creds: HubCredentials, log?: ClaimLog): void => {
  const file = secretsPath(dataDir);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(creds, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  if (process.getuid?.() === 0) {
    const uid = lookupId('-u', 'poshub');
    const gid = lookupId('-g', 'poshub');
    if (uid === undefined || gid === undefined) {
      log?.warn('user poshub not found; secrets file left owned by root');
    } else {
      fs.chownSync(tmp, uid, gid);
      fs.chownSync(dir, uid, gid);
    }
  }
  fs.renameSync(tmp, file);
};

/**
 * claim -> sign in once (prove) -> write secrets (0600) -> write hub section to config.
 * Never logs the secret or anon key.
 */
export const claimHub = async (
  cloud: CloudClient,
  dataDir: string,
  claimCode: string,
  opts: ClaimOptions,
): Promise<HubCredentials> => {
  const creds = await cloud.claim(claimCode);
  await opts.signIn(creds);
  writeSecretsAtomic(dataDir, creds, opts.log);
  saveHubSection(opts.configFile, {
    hubId: creds.hubId,
    storeId: creds.storeId,
    businessId: creds.businessId,
    hostname: creds.hostname,
  });
  opts.log?.info(`hub ${creds.hubId} claimed for store ${creds.storeId} (${creds.hostname})`);
  return creds;
};
