import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';

export interface HubSection {
  hubId: string;
  storeId: string;
  businessId: string;
  hostname: string;
}

export interface HubConfig {
  dataDir: string;
  httpsPort: number;
  httpPort: number;
  tillDistDir: string;
  downloadsDir: string;
  hub?: HubSection;
  updateWindow: { start: string; end: string };
  releaseChannel: string;
}

export class ConfigError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(`config error: ${field}: ${message}`);
    this.name = 'ConfigError';
    this.field = field;
  }
}

const port = z.number().int().min(1).max(65535);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (00:00-23:59)');
const nonEmpty = z.string().min(1);
const hostname = z
  .string()
  .max(253)
  .regex(
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i,
    'must be a DNS name',
  );

const hubSection = z
  .object({ hubId: nonEmpty, storeId: nonEmpty, businessId: nonEmpty, hostname })
  .strict();

const fileSchema = z
  .object({
    dataDir: nonEmpty,
    httpsPort: port,
    httpPort: port,
    tillDistDir: nonEmpty,
    downloadsDir: nonEmpty,
    hub: hubSection,
    updateWindow: z.object({ start: hhmm, end: hhmm }).strict(),
    releaseChannel: nonEmpty,
  })
  .partial()
  .strict();

type FileConfig = z.infer<typeof fileSchema>;

const DEFAULTS = {
  dataDir: '/var/lib/pos-hub',
  httpsPort: 443,
  httpPort: 80,
  tillDistDir: '/opt/pos-hub/current/till-dist',
  downloadsDir: '/opt/pos-hub/current/downloads',
  updateWindow: { start: '02:00', end: '05:00' },
  releaseChannel: 'stable',
};

const throwIssue = (error: z.ZodError, where: string): never => {
  const issue = error.issues[0];
  if (issue === undefined) throw new ConfigError('(root)', `invalid (in ${where})`);
  if (issue.code === 'unrecognized_keys') {
    const keys = issue.keys.join(', ');
    throw new ConfigError(keys, `unknown key(s) in ${where}`);
  }
  const field = issue.path.length > 0 ? issue.path.join('.') : '(root)';
  throw new ConfigError(field, `${issue.message} (in ${where})`);
};

const readFile = (filePath: string): FileConfig => {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new ConfigError(filePath, `cannot read config file ${filePath}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ConfigError(filePath, `invalid JSON in config file ${filePath}`);
  }
  const r = fileSchema.safeParse(json);
  if (!r.success) return throwIssue(r.error, filePath);
  return r.data;
};

const envPort = (env: NodeJS.ProcessEnv, key: string, field: string): number | undefined => {
  const v = env[key];
  if (v === undefined || v === '') return undefined;
  const r = port.safeParse(/^\d+$/.test(v) ? Number(v) : NaN);
  if (!r.success) throw new ConfigError(field, `${key}=${v} is not a valid port (1-65535)`);
  return r.data;
};

const envStr = (env: NodeJS.ProcessEnv, key: string): string | undefined => {
  const v = env[key];
  return v === undefined || v === '' ? undefined : v;
};

export const loadConfig = (
  env: NodeJS.ProcessEnv,
  filePath = '/etc/pos-hub/hub.json',
): HubConfig => {
  const f = readFile(filePath);
  const cfg: HubConfig = {
    dataDir: envStr(env, 'POS_HUB_DATA_DIR') ?? f.dataDir ?? DEFAULTS.dataDir,
    httpsPort: envPort(env, 'POS_HUB_HTTPS_PORT', 'httpsPort') ?? f.httpsPort ?? DEFAULTS.httpsPort,
    httpPort: envPort(env, 'POS_HUB_HTTP_PORT', 'httpPort') ?? f.httpPort ?? DEFAULTS.httpPort,
    tillDistDir: envStr(env, 'POS_HUB_TILL_DIST') ?? f.tillDistDir ?? DEFAULTS.tillDistDir,
    downloadsDir: envStr(env, 'POS_HUB_DOWNLOADS_DIR') ?? f.downloadsDir ?? DEFAULTS.downloadsDir,
    updateWindow: f.updateWindow ?? { ...DEFAULTS.updateWindow },
    releaseChannel:
      envStr(env, 'POS_HUB_RELEASE_CHANNEL') ?? f.releaseChannel ?? DEFAULTS.releaseChannel,
  };
  if (f.hub !== undefined) cfg.hub = f.hub;
  return cfg;
};

/** Read-modify-write the `hub` section; atomic via temp file + rename. */
export const saveHubSection = (filePath: string, hub: HubSection): void => {
  const parsed = hubSection.safeParse(hub);
  if (!parsed.success) return throwIssue(parsed.error, 'hub');
  const next = { ...readFile(filePath), hub: parsed.data };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tmp, filePath);
};
