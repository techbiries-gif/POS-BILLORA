import * as os from 'node:os';
import * as path from 'node:path';
import { HELPER_PORT } from '../contract/index.js';

/** Set by esbuild `define` at build time (Task 6). Undefined when running from source. */
declare const __POS_HUB_DOMAIN__: string | undefined;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface HelperConfig {
  port: number;
  hubDomain: string;
  dataDir: string;
  logLevel: LogLevel;
  /** Set when no hub domain was configured and the placeholder is in use. */
  hubDomainIsPlaceholder: boolean;
}

/** Placeholder until the real hub domain is decided (decision record round 5). */
export const PLACEHOLDER_HUB_DOMAIN = 'example.invalid';
const DATA_DIR_NAME = 'pos-print-helper';
const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

function dataDirFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (platform === 'win32') {
    const base = env['LOCALAPPDATA'] || path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(base, DATA_DIR_NAME);
  }
  if (platform === 'darwin') {
    // macOS is for development only; the shipped helpers are Windows and Linux.
    return path.posix.join(home, 'Library', 'Application Support', DATA_DIR_NAME);
  }
  const base = env['XDG_STATE_HOME'] || path.posix.join(home, '.local', 'state');
  return path.posix.join(base, DATA_DIR_NAME);
}

export function loadConfig(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): HelperConfig {
  const baked = typeof __POS_HUB_DOMAIN__ !== 'undefined' ? __POS_HUB_DOMAIN__ : undefined;
  const hubDomain = env['POS_HELPER_HUB_DOMAIN'] || baked || PLACEHOLDER_HUB_DOMAIN;
  const portRaw = env['POS_HELPER_PORT'];
  const portN = portRaw === undefined || portRaw === '' ? NaN : Number(portRaw);
  const port = Number.isInteger(portN) && portN >= 0 && portN <= 65535 ? portN : HELPER_PORT;
  const lvl = env['POS_HELPER_LOG_LEVEL'] as LogLevel | undefined;
  const logLevel: LogLevel = lvl !== undefined && LEVELS.includes(lvl) ? lvl : 'info';
  return {
    port,
    hubDomain,
    dataDir: env['POS_HELPER_DATA_DIR'] || dataDirFor(env, platform, home),
    logLevel,
    hubDomainIsPlaceholder: hubDomain === PLACEHOLDER_HUB_DOMAIN,
  };
}
