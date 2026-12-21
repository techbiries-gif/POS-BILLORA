#!/usr/bin/env node
// Local stand-in for `supabase test db`: creates a throwaway pos_base_test_* database on the
// local PostgreSQL, loads the Supabase stub + pgTAP (or the shim) + every migration, runs
// supabase/tests/*.test.sql, prints TAP, then drops the database.
//
// Usage: node scripts/db-test/run.mjs [--seed] [--keep] [--verbose] [name-filter ...]
import { basename } from 'node:path';
import { createTestDb, runTapFile, testFiles } from './lib.mjs';

const args = process.argv.slice(2);
const seed = args.includes('--seed');
const keep = args.includes('--keep');
const verbose = args.includes('--verbose');
const filters = args.filter((a) => !a.startsWith('--'));

const files = testFiles(filters);
if (files.length === 0) {
  console.error('no test files matched');
  process.exit(1);
}

let db;
try {
  db = createTestDb({ seed });
} catch (e) {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
}

let failures = 0;
let total = 0;
try {
  for (const f of files) {
    const r = runTapFile(db, f);
    total += r.passed + r.failed;
    const label = basename(f);
    if (r.ok) {
      console.log(`ok   ${label} (${r.passed}/${r.planned})`);
      if (verbose) console.log(r.output);
    } else {
      failures += 1;
      console.log(`FAIL ${label} (passed ${r.passed}, failed ${r.failed}, planned ${r.planned})`);
      console.log(r.output.replace(/^/gm, '    '));
    }
  }
} finally {
  if (keep) console.log(`kept database ${db.name}`);
  else db.drop();
}

console.log(
  failures === 0
    ? `All tests successful. Files=${files.length}, Tests=${total}`
    : `${failures} of ${files.length} test files failed. Tests=${total}`,
);
process.exit(failures === 0 ? 0 : 1);
