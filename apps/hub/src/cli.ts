import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createLogger } from './log.js';
import { loadConfig, type HubSection } from './config.js';
import { MIGRATIONS_DIR, openDb } from './db/open.js';
import { migrate } from './db/migrate.js';
import { createSupabaseCloud, secretsPath } from './cloud/supabase.js';
import { runSnapshotCommand, type SnapshotDeps } from './backup/snapshot.js';
import type { CloudClient } from './cloud/client.js';
import type { HubCredentials } from '@pos-base/cloud-contract';
import { claimHub, supabaseSignIn } from './pairing/claim.js';
import { isJournalEmpty, restoreFromCloud, RestoreIntegrityError } from './backup/restore.js';

/** Injectable dependencies for the CLI. */
export interface CliDeps extends SnapshotDeps {
  configFile?: string;
  /** Hub section of the loaded config, shown by `status`. */
  hub?: HubSection;
  /** Cloud used for claim(); null when POS_HUB_SUPABASE_URL / _ANON_KEY are unset. */
  bootstrapCloud?: () => CloudClient | null;
  /** Authenticated cloud built after a claim wrote the secrets. */
  cloudFor?: (dataDir: string) => CloudClient;
  signIn?: (creds: HubCredentials) => Promise<void>;
  out?: (s: string) => void;
  pageSize?: number;
}

const USAGE =
  'usage: pos-hub <command> [args]\ncommands: snapshot | pair <claimCode> | restore <claimCode> | status\n';

const envBootstrap = (): CloudClient | null => {
  const supabaseUrl = process.env.POS_HUB_SUPABASE_URL;
  const anonKey = process.env.POS_HUB_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) return null;
  return createSupabaseCloud({ dataDir: '', bootstrap: { supabaseUrl, anonKey } });
};

const NO_BOOTSTRAP =
  'cannot claim: set POS_HUB_SUPABASE_URL and POS_HUB_SUPABASE_ANON_KEY (bootstrap values from the back office)';

const runPair = async (
  code: string | undefined,
  deps: CliDeps,
  restore: boolean,
): Promise<number> => {
  const out = deps.out ?? ((s: string): void => void process.stdout.write(s));
  if (code === undefined || code === '') {
    process.stderr.write(`usage: pos-hub ${restore ? 'restore' : 'pair'} <claimCode>\n`);
    return 2;
  }
  if (restore && !isJournalEmpty(deps.db)) {
    deps.log.error('restore refused: database is not empty (events exist); nothing was changed');
    return 1;
  }
  const boot = (deps.bootstrapCloud ?? envBootstrap)();
  if (boot === null) {
    deps.log.error(NO_BOOTSTRAP);
    return 1;
  }
  let creds: HubCredentials;
  try {
    creds = await claimHub(boot, deps.dataDir, code, {
      configFile: deps.configFile ?? '/etc/pos-hub/hub.json',
      signIn: deps.signIn ?? supabaseSignIn,
      log: deps.log,
    });
  } catch (e) {
    deps.log.error(`claim failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  out(`hub paired: ${creds.hostname}\n`);
  if (!restore) return 0;
  try {
    const cloud = (deps.cloudFor ?? ((d: string) => createSupabaseCloud({ dataDir: d })))(
      deps.dataDir,
    );
    const r = await restoreFromCloud(deps.db, cloud, {
      storeId: creds.storeId,
      businessId: creds.businessId,
      now: deps.now,
      ...(deps.pageSize !== undefined ? { pageSize: deps.pageSize } : {}),
    });
    out(`restored ${r.events} events across ${r.tills} tills (master: ${r.master})\n`);
    if (r.master === 'failed') deps.log.warn('master data not pulled yet; sync-down will retry');
    out(
      "re-pair each till with a fresh code from the back office; they will push everything above this hub's cursor\n",
    );
    return 0;
  } catch (e) {
    deps.log.error(
      `restore failed${e instanceof RestoreIntegrityError ? ' (integrity)' : ''}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
};

const runStatus = (deps: CliDeps): number => {
  const out = deps.out ?? ((s: string): void => void process.stdout.write(s));
  const n = (sql: string): number => (deps.db.prepare(sql).get() as { n: number }).n;
  const status = {
    hub: deps.hub ?? null,
    events: n('SELECT COUNT(*) AS n FROM events'),
    pendingUnacked: n(
      'SELECT COUNT(*) AS n FROM events e LEFT JOIN event_cloud_ack a ON a.hub_seq = e.hub_seq WHERE a.hub_seq IS NULL',
    ),
  };
  out(`${JSON.stringify(status, null, 2)}\n`);
  return 0;
};

export const runCli = async (argv: string[], deps: CliDeps): Promise<number> => {
  const [cmd] = argv;
  switch (cmd) {
    case 'snapshot':
      return runSnapshotCommand(deps);
    case 'pair':
      return runPair(argv[1], deps, false);
    case 'restore':
      return runPair(argv[1], deps, true);
    case 'status':
      return runStatus(deps);
    default:
      process.stderr.write(cmd === undefined ? USAGE : `unknown command: ${cmd}\n${USAGE}`);
      return 2;
  }
};

const main = async (): Promise<number> => {
  const argv = process.argv.slice(2);
  const configFile = process.env.POS_HUB_CONFIG ?? '/etc/pos-hub/hub.json';
  const config = loadConfig(process.env, configFile);
  const db = openDb(`${config.dataDir}/hub.sqlite`);
  try {
    migrate(db, MIGRATIONS_DIR);
    const cloud = fs.existsSync(secretsPath(config.dataDir))
      ? createSupabaseCloud({ dataDir: config.dataDir })
      : null;
    const pino = createLogger();
    const log = {
      info: (m: string) => pino.info(m),
      warn: (m: string) => pino.warn(m),
      error: (m: string) => pino.error(m),
    };
    return await runCli(argv, {
      db,
      dataDir: config.dataDir,
      cloud,
      now: () => new Date(),
      log,
      configFile,
      ...(config.hub ? { hub: config.hub } : {}),
    });
  } finally {
    db.close();
  }
};

const argv1 = process.argv[1];
if (argv1 !== undefined && import.meta.url === pathToFileURL(argv1).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error('Fatal error:', err);
      process.exit(1);
    },
  );
}
