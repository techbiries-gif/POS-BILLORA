# Store hub (`apps/hub`)

## Database migrations are additive only

Files in `src/db/migrations/` may only add things: new tables, new nullable or defaulted columns,
new indexes and triggers. Never `DROP`, `RENAME`, rebuild a table, delete rows, or add a `NOT NULL`
column without a `DEFAULT`.

Reason: when an update is rolled back, the new version has already migrated the hub DB. If it also
accepted sales, the DB cannot be restored from the pre-swap snapshot (BIR: never lose an invoice),
so the previous version has to run on the newer schema. The updater restores the snapshot only when
the new version accepted no events (`decideRollbackDb` in `ops/updater/updater.ts`).

`test/migrations-additive.test.ts` enforces the rule. Applied migrations are immutable.
