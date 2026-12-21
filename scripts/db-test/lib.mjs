// Throwaway-database helpers for running Supabase migrations and pgTAP tests against a plain
// local PostgreSQL (no Docker). Every database this module creates is named pos_base_test_*
// and is dropped by drop(); it never connects to or changes any other database.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '..', '..');
const supabaseDir = join(repoRoot, 'supabase');

const PREFIX = 'pos_base_test';

const baseEnv = () => ({
  ...process.env,
  PGHOST: process.env.PGHOST ?? '/tmp',
  PGPORT: process.env.PGPORT ?? '5432',
});

const runPsql = (db, args, input) => {
  const r = spawnSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', db, ...args], {
    env: baseEnv(),
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

/** True when a local PostgreSQL answers (tests that need one skip otherwise). */
export const postgresAvailable = () => {
  try {
    execFileSync('pg_isready', [], { env: baseEnv(), stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export const migrationFiles = () => {
  const dir = join(supabaseDir, 'migrations');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(dir, f));
};

const pgtapInstalled = () => {
  const r = runPsql('postgres', [
    '-At',
    '-c',
    "select count(*) from pg_available_extensions where name = 'pgtap'",
  ]);
  return r.status === 0 && r.stdout.trim() === '1';
};

/**
 * Creates pos_base_test_<suffix>, loads the Supabase stub, pgTAP (or the shim), every
 * migration and optionally supabase/seed.sql.
 * @param {{ seed?: boolean, migrations?: boolean }} [opts]
 */
export const createTestDb = (opts = {}) => {
  const name = `${PREFIX}_${process.pid}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6)}`;
  if (!name.startsWith(`${PREFIX}_`) || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`refusing unsafe database name ${name}`);
  }
  const created = runPsql('postgres', ['-c', `create database ${name}`]);
  if (created.status !== 0) throw new Error(`create database failed: ${created.stderr}`);

  const db = {
    name,
    /** Runs SQL text; throws with psql's stderr on error. Returns stdout (unaligned, tuples only). */
    sql(text) {
      const r = runPsql(name, ['-At'], text);
      if (r.status !== 0) throw new Error(r.stderr.trim() || `psql exited ${r.status}`);
      return r.stdout;
    },
    /** Runs a file; returns the raw result without throwing. */
    file(path, extraArgs = []) {
      return runPsql(name, [...extraArgs, '-f', path]);
    },
    drop() {
      if (!name.startsWith(`${PREFIX}_`)) throw new Error(`refusing to drop ${name}`);
      runPsql('postgres', ['-c', `drop database if exists ${name} with (force)`]);
    },
  };

  try {
    db.sql(`alter database ${name} set search_path = "$user", public, extensions;`);
    const load = (path) => {
      const r = db.file(path);
      if (r.status !== 0) throw new Error(`${path}:\n${r.stderr}`);
    };
    load(join(here, 'supabase-stub.sql'));
    if (pgtapInstalled()) db.sql('create extension if not exists pgtap with schema extensions;');
    else load(join(here, 'pgtap-shim.sql'));
    if (opts.migrations !== false) for (const m of migrationFiles()) load(m);
    if (opts.seed === true) load(join(supabaseDir, 'seed.sql'));
  } catch (e) {
    db.drop();
    throw e;
  }
  return db;
};

/**
 * Runs one pgTAP file (which wraps itself in begin/rollback) and parses its TAP output.
 * @returns {{ ok: boolean, planned: number | null, passed: number, failed: number, output: string }}
 */
export const runTapFile = (db, path) => {
  const r = db.file(path, ['-At']);
  const output = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`;
  const lines = r.stdout.split('\n');
  let planned = null;
  let passed = 0;
  let failed = 0;
  for (const line of lines) {
    const p = /^1\.\.(\d+)$/.exec(line.trim());
    if (p) planned = Number(p[1]);
    else if (/^ok \d+/.test(line)) passed += 1;
    else if (/^not ok \d+/.test(line)) failed += 1;
  }
  const ok = r.status === 0 && failed === 0 && planned !== null && planned === passed && passed > 0;
  return { ok, planned, passed, failed, output };
};

export const testFiles = (filters = []) => {
  const dir = join(supabaseDir, 'tests');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.test.sql'))
    .filter(
      (f) => f.startsWith('000_') || filters.length === 0 || filters.some((x) => f.includes(x)),
    )
    .sort()
    .map((f) => join(dir, f));
};

export const readText = (p) => readFileSync(p, 'utf8');
