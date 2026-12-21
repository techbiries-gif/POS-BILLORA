# Change log

Every change to the project, newest first. Decisions themselves live in
`docs/decisions/2026-12-03-pos-foundations.md`; this log says what changed in the repo and why.

## 2026-12-11 — orchestrator (release 1 merged)

- Re-verified after three review rounds (36e25aa): core 393, escpos-transport 19, cloud-contract 16,
  Edge Function handlers 80, print helper 133 (+2 skipped), hub 375 (+7 skipped), back office 162,
  till 440 unit + 52 e2e, database 853; typecheck, lint and format clean.
- Accepted the executor's call: when the hub readably reports `kicked:false`, a no-sale ends as
  "drawer didn't open" even if the cashier says the slip printed (the hub's record wins).
- Merged `r1-build` into `main` and pushed both.

## 2026-12-11 — third review fixes

- Manager: three findings from the third pre-merge review; each new test was seen failing without its fix.
- Fix 3 (Minor): `pruneSnapshots` (`apps/hub/src/backup/snapshot.ts`) sorted by file name, so
  `hub-…-0300-2.sqlite` sorted before `hub-…-0300.sqlite` and `-10` before `-9`: the newer snapshot from the same
  minute was pruned. It now sorts by stamp, then the numeric collision suffix. Test in `snapshot.test.ts`.
- Fix 2 (Medium): a no-sale printed through the hub could lose its `drawer.opened` while the UI said "opened", and
  a `print.result` could point at an event never journaled.
  - Core: `drawer.opened` gains an optional `evidence?: 'printer' | 'cashier'` (absent = printer). It is inside the
    payload so it is hashed like any field; absent keeps every old hash. The cloud SQL stores payload as jsonb and
    the hub contract does not inspect it, so neither needed a change. The printed EJ marks a cashier open
    `DRAWER sale (cashier)`; the X/Z "Drawer opens" count already counts every `drawer.opened`, so it is no longer
    one short. Tests: `ej-text.test.ts`, `x.test.ts`.
  - Till (`printer.ts`): `record()` takes the evidence (`'printer' | 'cashier' | false`) and returns whether the print
    is on the record. A "Yes, it printed" that nothing proves (hub reply lost with the status unreadable, or the
    helper's uncertain case) journals the open with `evidence: 'cashier'`, for sales and no-sales; a readable hub
    status of `kicked:false` is proof of no open and wins. A pending no-sale that ends printed without an open
    (hub `printed` + `kicked:false`, or "Mark as printed" with `kicked:false`) writes nothing, shows "The drawer
    didn't open - press No sale again" and returns `failed`; a pending event never gets a `print.result` without
    its `drawer.opened`. Sale behaviour for `kicked:false` is unchanged (no open). Tests in `printer.test.ts`.
  - Supersedes the "unreadable status journals no open" part of fix 5 below.
- Fix 1 (Medium): the hub reported `kicked: 1` after a partial write. On the `uncertain` branch `kicked` is now
  `sentKick && bytesWritten >= bytes.length` (the drawer block is the last bytes). Test in `print.test.ts`: a
  write cut one byte short, then supervisor "mark done", leaves `kicked` false.

## 2026-12-11 — second review fixes

- Manager: eight findings from the second pre-merge review, one Sonnet executor and one commit per fix (entries below).
  Verified on `r1-build` with every fix together: core 391, escpos-transport 19, cloud-contract 16, supabase 80, print
  helper 133 (+2 skipped), hub 373 (+7 skipped), back office 162, till 436 unit + 52 e2e (whole-system day byte-matches,
  7 drawer opens, 32 events on till, hub and FakeCloud), database 853; typecheck, eslint and prettier clean. Each new
  test was seen failing without its fix (fix 1 also has a test through the real hub client with a fetch `TypeError`;
  fix 8's updater stops the service before measuring the journal, added in review). Decisions added to the decision
  record; new BIR consultant point: selling after the Z, and an unproven drawer kick after a "Yes, it printed".
  Graph rebuilt (`graphify update .`).
- Fix 5 (Medium): hub and till no longer disagree about whether the drawer kick went out. The hub reports
  `kicked` on every print job status and the till journals `drawer.opened` for a hub print only when it is true.
  - Hub: `PrintJobStatus`/`PrintJobStatusSchema` (`apps/hub/contract/index.ts`) gain a required `kicked: boolean`,
    stored in `print_jobs.kicked` (new additive migration `009_print_kicked.sql`, `ADD COLUMN ... DEFAULT 0`).
    `PrintQueue.attempt` sets it only on the attempt whose bytes reached the printer (`printed`, or `uncertain`
    with bytes written) and only if those bytes carried the kick (job flag or drawer block); a late attempt
    (kick dropped), a job without a kick, a supervisor reprint and `not_printed` leave it 0.
  - Till (`apps/till/src/print/printer.ts`): the `printed` case, "Mark as printed" (read from the resolve reply)
    and a cashier "Yes, it printed" after `lost` (one `printStatus` read) journal the open only when the hub says
    `kicked`. If that read fails, no open is journaled: an unproven open is worse than a missing one (the Z shows
    the gap and a supervisor can add it). The helper path is unchanged: the till sent the kick itself, so a
    helper `printed` (or uncertain then "Yes") with `kickDrawer` still journals the open; the helper contract is
    untouched. Queue flushes still never kick.
  - The till's 30 s deadline now starts before the first POST (`sendViaHub` passes its start to `pollHub`), so
    it never waits past the hub's cut-off, which runs from enqueue.
  - Older hub: the till parses the status with `kicked` optional (`apps/till/src/sync/hubClient.ts`) and a missing
    value reads as NOT kicked, so it never journals an unproven open.
  - Fake hub (`apps/till/e2e/fixtures/fakeHub.ts`) reports `kicked` like the real hub. Tests: hub `print.test.ts`
    (kicked true/false cases, reprint), `contract.test.ts`; till `printer.test.ts` (kicked false/true, mark-as-printed,
    lost + Yes, deadline from before the POST, client `kicked` default). The system day still shows 7 opens.
- Fix 7 (Low): the Z reading no longer computes from a journal read taken before the supervisor PIN. `runZReadingFull` (`apps/till/src/readings/readings.ts`) keeps the early read only for the clock-behind check; after approval it re-runs the training, shift-open and Z-already-done refusals and re-reads the journal, so an event journaled while the PIN dialog is open is inside the Z instead of falling between it and the next one. The X reading asks for no PIN, so it was left as is. Tests in `apps/till/test/readings/z.test.ts`: a late sale during the prompt is counted; a shift opened during the prompt is refused with no `reading.z` written.
- Fix 3 (High): the cloud Z projection now keys `z_readings.business_date` on the reading's own date
  (`payload.reading.businessDate`, the day the Z closes), not the event envelope's date.
  - Before, a Z for day D run the next morning (envelope D+1) took the D+1 key, and the later Z for D+1
    collided on `unique (till_id, business_date)` and was silently dropped.
  - New migration `20261211000500_z_projection_business_date.sql`: the body moved to
    `app.project_z_from_event()` (the trigger `app.project_z_reading()` calls it); `app.repair_z_readings()`
    rebuilds, in seq order, the Z history of every till with a mis-keyed row or a stored `reading.z` without
    a row (continuity_ok computed as before), and runs once in the migration. Idempotent.
  - Other projections checked: `daily_sales` Z part groups `z_readings` (now the reading's date: correct);
    its training part counts training events by envelope date (correct: activity on the day it happened);
    `journal_gaps` keys on seq only (n/a); the hub's `events.business_date` range queries select sale, void
    and refund events (envelope date is right); the back office Z history filters `z_readings.business_date`
    (the day the Z closes: right). No other projection was wrong.
  - Test: `supabase/tests/085_z_projection_business_date.test.sql` (9 checks; failed before with
    `have: 2026-12-06 / want: 2026-12-05`). `db:test` total 853 (was 844).
- Fix 2 (High): a sale after the day's Z locked the till for good (sale reopened `openBusinessDate`, next day demanded a Z that was refused as `Z_DONE`). Core `assertCanSell` now takes `lastZBusinessDate` and refuses (outside training) a sale dated on or before it with new `CoreError` code `Z_DONE_FOR_DAY`; `Z_REQUIRED` unchanged. Till `sellingGate` returns `z-done` with the store's configured cut-off; `completeSale` and the sales screen show "Today's Z reading is done. Sales resume after the business-day cut-off at HH:MM."; `openShift` refuses the same way (`ShiftError` `Z_DONE_FOR_DAY`, training exempt). Voids/refunds untouched. Tests: core `business-day.test.ts`, `e2e-day.test.ts`; till `businessDay`, `completeSale`, `SalesScreen`, `shift` tests (05:30 cut-off).
- Fix 6 (Medium): reprints printed the current rates. `salesInvoiceDoc` and `adjustmentSlipDoc`
  took the service charge %, VAT % and SC/PWD discount % labels from current master data, so a
  reprint after the owner changed a rate showed the new rate beside the old amounts. The invoice
  snapshot `refundBasis` is renamed `pricingBasis` (type `PricingBasis`; core types, `buildInvoice`,
  `computeRefund`, docs) and every printed rate label now comes from it through the new
  `receipts/pricing-rates.ts` (`printedRates`); only an invoice with no snapshot (legacy or frozen
  vectors) falls back to current settings. Line-level labels print no rates. The hub reprint
  (`makeReprintDoc`) already reads the invoice from the journal and calls the same `printDocFor`,
  so it is fixed by the same change. The frozen journal and cloud-contract vectors are unchanged
  (no snapshot; the generated event-hash vectors use that same invoice). Tests: core
  `sales-invoice.test.ts` and `adjustment-slip.test.ts`, hub `print.test.ts` (reprint path, rates
  changed after the sale). Earlier entries below that say `refundBasis` mean what is now `pricingBasis`.
- Fix 1 (High): a double print is no longer possible from the till. A browser's fetch rejects with the same
  `TypeError` for "connection refused" and "reset after the request was sent", so `HubUnreachable.requestNotSent`
  and the `instanceof TypeError` classification are removed from `apps/till/src/sync/hubClient.ts`; no caller may
  treat a hub failure as "not sent". In `apps/till/src/print/printer.ts` the helper is now used for an original
  only when connectivity already said standalone before the first attempt (or there is no hub client). Once the
  hub path is chosen every POST failure (unreachable of any kind, 5xx) is "may have reached the hub": `sendViaHub`
  never returns `unreachable` (kind removed), it polls `GET /v1/print/:jobId` to the 30 s deadline (404 and
  transport errors count as unknown), then `lost` -> `uncertain` -> "Did <doc> print?". "No" journals
  `document.reprinted` and prints a REPRINT (no drawer kick) straight through the helper (`attempt` option
  `via: 'helper-only'`, no second hub wait or question); helper absent or `failed` -> the reprint is queued
  (flushed through the hub later, no kick); helper `uncertain` -> the existing helper question. A pending no-sale
  keeps its behaviour ("press No sale again"). `flushQueue` keeps the row (same jobId) on `lost` (tested).
  Residual: a real hub outage while connectivity still says online costs one 30 s wait and one question per
  document until connectivity flips to standalone. Tests: `printer.test.ts` (reset-after-send printed once and
  never via the helper; real outage -> no helper original, Yes, No -> helper REPRINT without kick or
  `drawer.opened`, No with helper absent/failed -> queued reprint, helper uncertain, no-sale, flush keeps row;
  the old "refused falls to the helper" tests removed) and `printer.test.ts` "real hub client" test (real `createHubClient`, fetch TypeError on both POSTs, hub printed: helper never called; fails on the old code) and `connectivity.test.ts` (TypeError and timeout both
  plain `HubUnreachable`). The four till e2e specs (print-hub-down, helper-real, reprint, no-sale) pass unchanged.
- Fix 8 (orchestrator's call): hub updater rollback no longer fights SQLite migrations.
  - Rule: hub migrations are additive only (expand only), so the previous version can run on the newer schema.
    Documented in the header of `apps/hub/src/db/migrate.ts` and in the new `apps/hub/README.md`.
  - `apps/hub/src/db/migration-lint.ts` (`findNonAdditive`) flags DROP, RENAME, ALTER ... DROP/RENAME, DELETE FROM,
    table rebuilds and NOT NULL columns without DEFAULT; `test/migrations-additive.test.ts` runs it over all
    migrations (all eight pass, nothing allow-listed), proves it on sample strings, and checks that old-style
    journal and print-job statements still run on the latest schema.
  - Updater (`ops/updater/updater.ts`): the pre-swap snapshot (already taken) is now measured (event count and max
    hub_seq). On rollback, `decideRollbackDb` restores it only if the journal did not grow (service stopped, DB file
    replaced via `restoreSnapshotFile` in `backup/snapshot.ts`, restarted). If the new version accepted events the
    live DB is kept and alert `update_rollback_db_kept` is raised. `UpdaterDeps.service` gained `stop()`
    (`systemctl stop pos-hub`). A restore also discards print jobs queued since the snapshot.
  - Race fix: on rollback the service is always stopped BEFORE the live journal is read and the decision made; if
    `stop()` throws the DB is kept (never restored). Tests cover a last-moment sale during stop and a failing stop.
  - Tests: `test/updater.test.ts` (restore when no events; keep when an event was accepted; pure decision).
- Fix 4 (High): printed and displayed times are now Asia/Manila (fixed UTC+08:00), not the raw UTC of the
  `Z` timestamps production emits (invoices, void/refund/no-sale slips and X/Z From/To were 8 hours behind).
  - Core: new `packages/core/src/time/manila.ts` with `formatManila(iso, 'minute' | 'second')` (any input
    offset, invalid input throws `CoreError`) and the single `PH_OFFSET_MS`, now shared by `businessDateFor`;
    both are exported from core. `formatIssued` (`receipts/common.ts`) and the EJ text stamp
    (`journal/ej-text.ts`) use it.
  - Till: `ui/manilaTime.ts` (`clockTime`, `dateTimeSeconds`) for the transactions list times and the
    reading summary From/To (were the device zone and raw UTC). `formatLocal` in `readings/readings.ts`
    already set `timeZone: 'Asia/Manila'`; left as is.
  - Hub: the status page shows last-seen, last sync, alert time and certificate expiry in Manila time.
  - Back office: `formatWhen` (till/hub last seen) and the pairing-code expiry use `formatManila` instead of
    the browser zone.
  - Left alone on purpose: JSON/CSV data (hub reports API, back-office journal export keep raw ISO),
    backup file names (local time of the hub), log lines.
  - Tests (written first): `core/test/time/manila.test.ts`; receipt, slip, X/Z and EJ tests now use
    `Z`-suffixed inputs; hub status page test; till `ui/manilaTime.test.ts`; back-office last-seen test.
    Known-answer hash vectors are unaffected (formatting is not hashed).

## 2026-12-11 — release 2 planning

- Kitchen printing and modifiers manager: wrote `docs/decisions/board/r10-kit.json`.
  - It has 15 decisions plus 3 sub-decisions, with ids prefixed `r2-kit-`, in the areas "Release 2 · Kitchen
    printing" and "Release 2 · Modifiers".
  - Urgent: `r2-kit-hubdown` (who prints kitchen tickets when the hub is down), `r2-kit-routing` and
    `r2-kit-mod-tax`.
  - Five are visual and their mocks are still `null`: `r2-kit-changes`, `r2-kit-ticket`, `r2-kit-courses`,
    `r2-kit-mod-tax` and `r2-kit-mod-screen`.
  - Mock briefs for their 15 options are in `docs/decisions/board/r10-kit-mocks.md`.
  - Sources: Raptor FO5.10, FO6.1/6.2, FO7.1–7.3, FO8.8, FO10.3, FO11.1 and the KP1–KP3 fields on the Amend PLU
    screen (page 26). The Philippine documents say nothing about kitchen tickets or modifiers, so the open
    points are listed for the BIR consultant.
- Front of house and split bills (manager): added `docs/decisions/board/r10-foh.json`. It holds 13
  decisions (ids `r2-foh-*`), each with sub-decisions; 3 are urgent and 3 are visual. It covers:
  - who holds a shared open table when the hub is down
  - journaling of table changes
  - floor screen, orders without a table, guest count
  - move/join rules, open tables at day end
  - invoice per split, shared dishes, seats, split screen
  - SC/PWD on split tables, the pre-payment bill

  Also added `docs/decisions/board/r10-foh-mocks.md`, the mock briefs for the three visual
  decisions. One table (Table 12, ₱2,240 food, 4 guests, one senior) is used throughout:
  - ₱2,464 total before the discount
  - ₱400 + 3 × ₱616 = ₱2,248 split by seat

  Sources: Raptor FO3, FO4, FO12, FO15–FO19 and FO22 (`docs/manual/general/Image (12)`, `(13)`, `(35)`,
  `(39)`–`(42)` and `(56)`), the BIR checklist items 11 and 24, and the till's current one-draft cart
  (`apps/till/src/sale/cartStore.ts`). No code changed.

## 2026-12-11 — pre-merge review fixes

- Manager verification on `r1-review-int` (all fixes together): core 379, escpos-transport 19, cloud-contract 16,
  supabase (Edge Function handlers + vector check) 80, print helper 133 (+2 skipped), hub 358 (+7 skipped), back
  office 161, till 412 unit + 52 e2e (whole-system day: till, hub and FakeCloud hold the same 32 events; Z
  VATable + VAT 1,130.00), database 844; typecheck, eslint and prettier clean. Each new test was seen failing
  without its fix. Graph rebuilt (`graphify update .`).
- **X/Z VAT breakdown nets voids and refunds (review open question, settled by the manual).** `vatableSales`, `vatAmount`, `vatExemptSales`
  and `zeroRatedSales` on X and Z readings were plain sums over `sale.completed`, while `netSales`
  already subtracted voids and refunds, so the lines did not add up. The two real Rustan Z-reports
  (`docs/manual/permits` Image (13)/(14)) print VATable + VAT + Non-VAT equal to Net Sales after the
  refund. `computeXReading` (and so Z, the hub's `/v1/reports/reading` and the cloud's stored payload)
  now subtracts each live void's `reversed` and each live refund's `refunded` for those four fields,
  using the same events as `voidAmount`/`refundAmount`. Grand total still grows by GROSS sales
  (unchanged). `serviceCharge`/`serviceChargeVat` were checked and left as plain sums: `netSales` adds
  them back and subtracts voids/refunds by `totalDue` (which includes them), so netting them as well
  would double-count. New `packages/core/test/readings/vat-netting.test.ts`; pinned numbers updated in
  `x.test.ts` and the hand arithmetic in `apps/till/e2e/system-day.spec.ts` (VATable + VAT 1,420.00 -
  50.00 void - 240.00 refund = 1,130.00; run that spec).
- Cloud ingest verifies every event's hash and chain link (review question: "does `hub_push_events`
  recompute hashes?" It did not; a tampered payload with a stale hash was stored).
  - database: migration `20261211000400_verify_event_hash.sql`. New `app.utf16_units`, `app.canonical_json(jsonb)`
    (core's `canonicalJson` in plpgsql: keys sorted by UTF-16 unit, JSON.stringify strings and numbers) and
    `app.event_hash(jsonb)` (SHA-256 hex via pgcrypto). `hub_push_events` now rejects per event, never stores:
    `hash_mismatch` (hash is not SHA-256 of the canonical envelope without `hash`), `chain_break` (prevHash is not
    the stored seq-1 hash, seq 1 is not genesis, or - new - the stored seq+1 does not point back at this event,
    so a gap fill cannot break a link), `invalid` (a stray envelope key, or a number the hash cannot reproduce:
    integers beyond 2^53, decimals of more than 15 significant digits or below 1e-6). Order: shape, store, till,
    duplicate/conflict, till_retired, chain, hash.
  - Why SQL and not an Edge Function: the hub calls `rpc('hub_push_events')` straight through PostgREST, so an
    Edge Function check could be bypassed.
  - cloud-contract: `PushResult.reason` and `PushResultSchema` learn `hash_mismatch`. The hub already parks any
    rejection other than `chain_break` and raises a `cloud_rejected` alert, so `hash_mismatch` is parked once
    and not retried.
  - FakeCloud (`apps/hub/test-support/fake-cloud.ts`) verifies hash and chain like the real cloud, so hub tests
    and the whole-system e2e behave the same.
  - Tests: new generated pgTAP file `supabase/tests/075_event_hash.test.sql` (42 checks) built from core
    (`supabase/test-support/event-hash-vectors.ts`, regenerate with
    `corepack pnpm --filter @pos-base/supabase gen:event-hash-vectors`); vitest
    `supabase/test/event-hash-vectors.test.ts` fails when it is stale. It covers sale with SC/PWD and
    "Peña"/"₱"/emoji, void, refund, reading.x/z, drawer.opened with control characters and U+2028, till.retired,
    0 and 123456789012 centavos, nested arrays/objects, null fields, key order beyond the BMP, tampered payload
    and altered hash (`hash_mismatch`), wrong prevHash (`chain_break`), a valid chain, the gap-fill link.
    Existing db tests 026, 027, 070, 090 now build events with real hashes (`app.event_hash`) instead of
    fake ones. Hub: FakeCloud and sync-up tests; cloud-contract: schema test.
- **Refunds use the sale's own service-charge rate and tax settings (High).** `computeRefund` used the
  current master data and settings, so a P659.99 dine-in sale refunded after the owner set the service
  charge to 0 paid back P600.00. The invoice now carries a never-printed `refundBasis`
  (`{ serviceChargeBp, tax: TaxSettings }`) frozen in `buildInvoice` (the category's VAT class was
  already frozen per line in `InvoiceLine.taxClass`). `computeRefund(invoice, lines, alreadyRefunded)`
  no longer takes settings or master data, uses only that snapshot, and so works if the sales category
  was deleted; an invoice without a snapshot throws `INVALID_MASTER_DATA`. A full refund equals
  `invoice.totals` field by field (as a void does) and partial refunds add up to it. `serviceChargeFor`
  and `totalsForLines` now take just `{ serviceChargeBp }` instead of a whole category. Callers updated
  (till `sale/refund.ts`, `RefundScreen.tsx`, tests). Printed invoice bytes, journal validation, hub,
  cloud and back office are unchanged (none inspect the invoice shape). New tests:
  `packages/core/test/adjustments/refund-snapshot.test.ts` and a till refund test. The frozen
  known-answer journal vector and cloud-contract fixture are deliberately untouched (hash must not
  change); their invoice has no `refundBasis`.
- Fix 5 (Medium): a fresh pairing (no `resume`) no longer revokes a live device and hands its seq numbers and
  invoice serials to a new one. `pairTill` (`apps/hub/src/pairing/tills.ts`) now refuses a non-resume pair with
  409 `till_in_use` when the till has an unrevoked token and the hub cannot show it holds everything: no head
  report in `till_seen`, `head_seq` above the hub's contiguous seq, or the head report older than the last
  stored event. The check runs before the code is consumed, any token revoked or any attempt counted, so a
  refusal uses up nothing. A till with no live token, or one whose head equals the contiguous seq and is not
  older than the last event, pairs as before. `till_in_use` is in the hub contract `PairError` codes; the till
  shows "This till is still in use on another device ..." (`pairErrorMessage`); the back office pairing code
  dialog tells the manager to retire a broken or lost till and set up a new one. The e2e fake hub returns
  `till_in_use` the same way. Resume failures (`journal_mismatch`, `pairing_code_wrong_till`) are now tested to
  leave token, code and attempts alone. Tests: hub `pairing-in-use.test.ts`, `pairing-resume.test.ts`; till
  `contracts.test.ts`; back office `Stores.test.tsx`. `pairing.test.ts` and `till-retire.test.ts` were updated:
  a re-pair without resume now needs a head report, and a head ahead of the hub is refused.
- till: a lost hub reply no longer prints the document twice (review finding 2, High).
  - `HubUnreachable` now carries `requestNotSent`: true only for a connection failure (fetch `TypeError`:
    refused, DNS, offline); a timeout/abort (`DOMException`) or anything unclear is false ("may have reached
    the hub"). Default false.
  - `sendViaHub` falls back to the print helper (`unreachable`) only when every POST attempt was a certain
    connection failure. After a timeout, a 5xx or any other "may have reached" failure it keeps polling
    `GET /v1/print/:jobId` to the existing 30 s deadline; while the POST may still be in flight a 404 or a
    transport error counts as "unknown" and polling continues (a 404 after an answered POST is still `lost`).
    Still unknown at the deadline: `lost`, so `uncertain` is recorded and the existing "Did invoice ... print?"
    flow runs. Applies to every document (invoice, void/refund slip, no-sale slip, readings), to the drawer
    kick (journaled once, only when the print is confirmed) and to queue flushes.
  - Tests (`apps/till/test/print/printer.test.ts`, `test/sync/connectivity.test.ts`): reply lost then hub
    printed (one print, no helper, one kick); 404s while unknown; status never answers; all 404s to the
    deadline; no-sale slip; timeout then refusal on the retry; connection refused still falls to the helper;
    standalone still goes to the helper; client classification.
  - Residual risk (for the BIR consultant / review): a browser's fetch gives the same `TypeError` for a
    refused connection and for a connection reset after the request was sent, so a reset on both attempts is
    classed "not sent". The window is narrow (hub dies mid-request twice running).
  - e2e: no spec assumptions change (`print-hub-down`, `helper-real` take the hub offline, which is standalone
    mode or a connection refusal); run those two specs plus `reprint.spec.ts` to confirm.
- Fix 3 follow-up (manager): the hub's stored-Z recompute (`/v1/reports/reading`) now slices the full journal
  at the stored `reading.z`'s position instead of the business-date-filtered list, so an event journaled
  before the Z but tagged with a later business date (clock ran ahead, then set back) is counted, as the
  till counts it. Test: hub `reports.test.ts` "a stored Z covers every event before it in the journal".
- Fix 3 (Medium): a Z (or X) reading no longer drops events by time. Core `windowEvents` now windows
  by journal position only (after the last `reading.z`, or the shift's open..close); the old
  `occurredAt <= to` cut is gone, so sales stamped after a Z's `to` (till clock stepped back by an
  NTP fix or a manual change) are no longer excluded from every Z for ever. `from` is the first
  covered event's time (the reading's own `to` when it covers nothing); `to` is the reading's own
  time, printed metadata only. The hub's `/v1/reports/reading` recompute uses the same core code, so
  till, hub and cloud agree; the cloud's `app.project_z_reading` only projects payload totals and
  uses no window, so there is no SQL change. The till now refuses a Z when its clock is behind the
  last journal event (`ReadingError` code `CLOCK_BEHIND`: "The till clock is behind the last sale
  (...). Fix the date and time before the Z reading."), before asking for the supervisor PIN. Tests:
  core z/x (out-of-order event counted, `to` no longer cuts), hub reports (Z recomputed and matched
  with a sale stamped after its Z's `to`), till z (clock-behind refusal writes nothing).
- hub print queue: the drawer kick is dropped on any print attempt that starts later than
  `PRINT_KICK_DEADLINE_MS` (30 s, new in `@pos-base/hub/contract`) after the job was enqueued. The till stops
  waiting at that deadline and journals no `drawer.opened`, while the hub retries for up to 10 minutes, so a
  late success used to open the drawer with nothing recorded. A late attempt removes the `kick_drawer` flag
  AND any drawer block the till put in the doc, stores both on the row (so nothing later can kick) and logs a
  warning. A supervisor `reprint` after `uncertain` was already kick-free; a test now pins that.
  The till's `HUB_DEADLINE_MS` is now this shared constant (no value change). Tests: hub `print.test.ts` (3 new).
  No till e2e spec is affected.
- Fix 6 (Low): per-head mixed SC + PWD with `half-up` rounding could claim more eligible gross than
  exists (e.g. 1 centavo, 2 diners, 1 SC + 1 PWD gave 2 centavos of share). `sharesByKind` in
  `packages/core/src/tax/sc-pwd.ts` now computes the SC share first and caps the PWD share at
  gross minus SC share, per tax class. Truncation is unchanged (it cannot overflow). New test
  `packages/core/test/tax/sc-pwd.share-cap.test.ts`: the 1-centavo example plus a fast-check
  property (2,000 runs, both rounding modes, diners 1..30, sc+pwd <= diners) asserting each class
  share is between 0 and the eligible gross and the regular remainder is never negative.

## 2026-12-11 — orchestrator

- Re-verified round 9 (fb7645f): database 802, back office 161, cloud-contract 15, Edge Function
  handlers 78, hub 343 (+7 skipped); typecheck, lint and format clean.

## 2026-12-11 — round 9

- database: migration `20261211000100_owner_finish_unused_till.sql`.
  - `owner_finish_unused_till_retire(p_till)`: owner of the business only (admins, platform admins, hubs and
    other businesses get `not_authorized`), only from `retiring` (`till_not_retiring`). It locks the till row,
    then refuses with `till_has_records` (any journal record in the cloud, or a hub report with head > 0 or
    unsent sales > 0) or `till_was_paired` (see below). Otherwise it sets `retired`, `retired_by = 'owner'`
    (new allowed value) and writes a `till_status_events` row (retiring to retired, actor `member`, the owner's
    id, reason "owner finished retiring: till never paired, no records", cloud seq and reported head).
  - "Never paired" is `tills.pairing_code_first_issued_at` (new, permanent, set only by
    `app.store_till_pairing_code`, not in any API column grant). The cloud cannot see pairings or tokens, but a
    hub pairs a till only with a cloud-issued code, so "no code ever issued" implies never paired and no token.
    A till that was issued a code but never used it still needs support (the cloud cannot tell an unused code
    from one used offline). The marker is backfilled from existing codes. A hub report with `last_seen_at`
    also counts as paired.
  - Race: `store_till_pairing_code` now locks the till row (`for update`), so issuing a code and finishing
    serialise; a code issued after finish gets `till_inactive`.
  - Pairing codes of a retired till: a trigger on `tills` deletes the till's `till_pairing_codes` row when it
    becomes `retired` (any path), so an earlier unused code leaves hub master data. The hub already refused to
    pair a retired till (`pairing_code_invalid`, `till-retire.test.ts`).
  - `till_sync_overview` gained `can_finish_unused` (retiring and no blocker) and was recreated.
- cloud-contract: `database.types.ts` hand-patched (new column, RPC, overview column); the generator output
  loses the hand-written `active?: never` and the overview return type, so it was not used as is.
- back office: "Finish retiring" button (owner only, only when `can_finish_unused`) with a confirm dialog; error
  messages for `till_has_records` and `till_was_paired`; retired rows show "finished by the owner (never
  used)". `adminFake` takes a `role`. Tests in `TillRetire.test.tsx`.
- db tests: `027_owner_finish_unused_till.test.sql` (38).

## 2026-12-10 — orchestrator

- Re-verified round 8 and its follow-ups on `r1-build` (91cc3f5): core 363, escpos-transport 19,
  cloud-contract 15, Edge Function handlers 78, print helper 133 (+2 skipped), hub 343 (+7 skipped),
  back office 153, till 400 unit + 52 e2e, database 764; typecheck, lint and format clean.
- Board round 9 published (`docs/decisions/board/board-r9.json`, `make_r9.py`): can an owner finish
  retiring a till that never sent a record.

## 2026-12-10 — round 8 follow-ups

- hub contract: the 409 `till_retired` error gained an optional `head: { seq, hash }`, the hub's stored
  `till.retired` event for that till (read after the batch rolled back, so it is only ever an event the hub
  really holds). `POST /v1/events` and `ingestEvents` return it; tests in `till-retire.test.ts`.
- till: lost reply on the final `till.retired`. On 409 `till_retired` a sealed till compares the hub's head
  with its own `till.retired` (seq and hash). Equal: the sent outbox rows are removed (outbox only, never the
  journal) and the retired block shows. Different or no head: the blocking error "Hub says this till was
  retired — call support" is raised and the rows stay (a sealed till used to stay silently on "Finishing").
  Tests in `outbox.test.ts`; the e2e fake hub returns the head too.
- hub: print resolve gained the outcome `not_printed` (same endpoint, same supervisor PIN check). An
  `uncertain` job becomes `failed` (`kick_drawer` cleared, `resolved_by` set); nothing is sent to the printer.
  A job already `failed` is left as is (retry-safe); any other state is 409 `not_resolvable`. Tests in
  `print.test.ts`.
- till: for an uncertain hub print of a "No sale" slip the resolve dialog shows "It printed — mark done" and
  "No, it didn't print" (no Reprint, which a no-sale never allowed). "No" sends `not_printed` with the
  supervisor PIN, tells the cashier the drawer was not opened, journals nothing. `ResolveChoice` gained
  `not_printed`; test in `printer.test.ts`.
- back office: "Keep till" refused with `till_sealed` (the till sealed first) shows "This till has already
  finished retiring and can't be kept. Set up a new till instead." and refreshes the list. No grace period.
  Test in `TillRetire.test.tsx`. No SQL change.
- decisions: the three calls, the accepted 5-minute retiring delay and the unsent "NO SALE" numbering question
  (stays on the BIR consultant list) are in the round 8 Notes of the decision record.

## 2026-12-10 — round 8

- Round 8 verified and closed (manager). Gate on `r1-build`: core 363, escpos-transport 19,
  cloud-contract 15, Edge Function handlers 78, print helper 133 (+2 skipped), hub 341 (+7 skipped), back
  office 153, till 396 unit + 52 e2e, database 764; typecheck, eslint and prettier clean. `graphify update .`
  run. `docs/PROGRESS.md` has the round 8 status and a "Retiring a till" section. The decision record has the
  round 8 #1 safety rules.
- Manager: the hub contract gained `TillHeadSchema` (optional `head` on `POST /v1/events`) and the 409
  `till_retired` error before the hub and till work started, so both shared one contract.
- Manager: the hub's till report now uses cloud-contract `TillReport` and `MAX_TILL_REPORTS`. Figures the hub
  does not know (a till that has not reported a head, e.g. after a restore) are sent as null, never as
  "now" or 0.
- Manager: the back office "Remove till" dialog says when a till has not reported its unsent sales, and
  that the shift must be closed before the till retires (test added, back office 153).
- Manager's call: a retiring till also refuses to open a new shift (till `ShiftError` `TILL_RETIRING`), since a new
  shift only delays sealing.
- Kept: the 5,000-record re-pair cap (round 8 #3, no code change).

- till: a retiring till refuses to OPEN a new shift (`openShift` throws `ShiftError` code `TILL_RETIRING`;
  the open-shift screen is disabled with "This till is being retired. No new shifts."). An open shift can
  still be closed. Decided by the manager (round 8 question 1).
- hub (retire a till): master data `status` is read with core `tillStatus()`; `retiring` behaves like active
  (token, events and re-pairing accepted), `retired` is refused as before (401 `till_revoked`,
  `pairing_code_invalid`). A cleared `active` flag still means retired.
- hub: ingest refuses any event after a stored `till.retired` (also inside the same batch) with 409
  `till_retired` and the event id; `till.retired` itself is a normal chained event. The hub deliberately does NOT
  refuse chained events from a retiring till, so a sale made offline before the till learned it is retiring
  is still stored; the till enforces "no new sales".
- hub: migration `008_till_head.sql` (expand-only) adds `head_seq`, `unsent_sales`, `head_reported_at` to
  `till_seen`; `POST /v1/events` stores the optional `head` after a successful ingest only.
- hub: `CloudClient.reportTills(reports)` calls RPC `hub_report_tills` (`TillReport` type lives in
  `src/cloud/client.ts`); the up-sync sends `{ tillId, hubContiguousSeq, headSeq, unsentSales, lastSeenAt }` for
  every master-data till it has seen or holds events for, when the figures changed or every 5 minutes, retrying
  a failure after 30 seconds, never blocking event pushes. `headSeq` = max(reported head, hub contiguous seq).
  FakeCloud records reports.
- hub: `/v1/status` and `/hub` mark retiring tills ("retiring"); retired tills are no longer listed.
- till: retiring a till. The till reads its own `status` from master data (`tillStatus()`). While
  `retiring` it refuses to START a sale: `cartStore.addPlu` throws `SaleBlockedError` for a cart with no
  live line (guard in the cart, not only the UI), the sell screen search is disabled, and a banner reads
  "This till is being retired. No new sales." (plus "Close the shift to finish retiring this till." while a
  shift is open). A bill that already had lines can still be finished or cleared; voids, close shift, X/Z,
  reprints and sync are untouched. Back to `active` restores selling.
- till: sealing (`src/retire/seal.ts`). Retiring + no open shift + not training + empty outbox (every
  event acknowledged) journals exactly one `till.retired` (`lastInvoiceDocumentNo` = last live sale's
  document number or null). The journal is the guard against a second one (core refuses anything after it).
  Evaluated on journal, master data and outbox changes.
- till: `RetiredScreen` full-screen block once the journal holds `till.retired` ("Finishing — sending the
  last records to the hub", then "This till has been retired. All its sales have been sent." when the outbox
  is empty). It beats the re-pair screen (`shellBlock`). Before sealing, a revoked retiring till still
  shows the re-pair screen.
- till: every `POST /v1/events` carries `head: { seq, unsentSales }`; hub error 409 `till_retired` stops
  the outbox (no blocking error when the till is itself sealed).
- till e2e: fake hub gets `setTillStatus`, `heads()`, 409 `till_retired` after `till.retired`, and treats a
  retired till as revoked; new `e2e/retire.spec.ts` (2 tests).

- core: new terminal journal event `till.retired` (payload `{ lastInvoiceDocumentNo: string | null }`),
  15 event types now. EJ text line "TILL RETIRED LAST SI <no|NONE>". It prints nothing on paper
  (`printDocFor` says NOT_PRINTABLE, like shift events). It changes no X/Z totals, grand total or serials.
- core: terminal rule. `TillState` gains `retired` and `retiredSeq`; `applyEvent` throws the new
  `CoreError` code `TILL_RETIRED` for any event after `till.retired`; `verifyChain` returns
  `reason: 'retired'` for an otherwise valid event after it. Exported `TERMINAL_EVENT_TYPE` and
  `isTerminalEvent(e)` so hub and till share one definition.
- core: master data. `TillRegistration.status?: 'active' | 'retiring' | 'retired'` (type `TillStatus`),
  validated when present; `tillStatus(till)` defaults a missing status to `active ? 'active' : 'retired'`.
  Test fixtures and `packages/cloud-contract/fixtures/store-master.json` carry `status`.
- Tests: new `till-retired.test.ts`, till-status cases in `master-data.test.ts`; API-surface pins updated.
- "No sale" key (round 8 #2). Core: `drawer.opened` gains optional `noSaleReason` ('change' | 'count' |
  'other'), `note` (only for 'other', required there, max 60 characters) and `slipAt`; old events stay
  valid (a no-sale without `noSaleReason` is still a bare drawer block). New core `noSaleSlipDoc`
  (`receipts/no-sale-slip.ts`): business header, "NO SALE", till name and MIN, date/time, cashier,
  supervisor, reason, "THIS IS NOT AN OFFICIAL RECEIPT" (BIR checklist item 11), no invoice or slip
  number. `printDocFor` and the electronic-journal text render it from the `drawer.opened` event.
  Raptor spec has no no-sale page (only the float-in slip), so nothing was added from it.
- Order of operations: the till fixes the would-be payload (slip time `slipAt` included) and an event id
  first, prints the slip with the kick from exactly that payload (`printer.printNoSale`), and only a
  confirmed print (hub `printed`, helper `printed`, or an uncertain job settled as printed) seals that same
  payload under that same id in the same append as `print.result` (`EventDraft.eventId` is new). The slip
  prints `slipAt`, not the seal time, so core rebuilds it byte for byte from the journaled event.
  Failed, timed-out, unanswered or "No, it did not print" journals nothing; a pending no-sale is never queued
  (no late kick) and cannot be reprinted (hub Reprint is refused; press No sale again).
- Till: `sale/noSale.ts` flow (no shift -> refused; training -> refused, no PIN, no slip, no drawer, no
  event, because training sales never kick; reason and note checks; supervisor PIN; print), `NoSaleDialog`
  and a "No sale" key in the sales header (disabled without an open shift or in training).
- Tests: core 348 (was 340), till 373 unit (was 353) + 50 e2e (was 47; hub path, helper path, disabled
  without a shift). Readings already counted every `drawer.opened`; X and Z tests now cover no-sale.
- Retiring a till, cloud side and back office (executor). New migration
  `supabase/migrations/20261210000100_till_retire.sql`:
  - `tills.status` (`active` / `retiring` / `retired`) plus `retiring_since`, `retired_at`, `retired_by`
    (`till` / `override`), `retired_final_seq`. `tills.active` is now a generated column
    (`status <> 'retired'`), so a retiring till still counts as active for pairing codes, hub master
    data and `daily_sales.till_count`. Tills that were inactive become `retiring`. `daily_sales` is
    recreated around the column swap. API roles can no longer write status, active or the retire columns
    (column-level insert/update grants on `tills`).
  - `hub_masterdata` now also sends `status` for every till. `journal_events` accepts the new type
    `till.retired`. `hub_push_events` rejects anything after a till's `till.retired` (reason
    `till_retired`) and completes the retirement itself (`app.complete_till_retire`) once the cloud holds
    seq 1 through the terminal event, including when the terminal event arrives before a gap is filled.
    Events from a till retired by override are still accepted.
  - New tables `till_status_events` (append-only audit, protected by triggers even for the owner) and
    `till_sync_reports` (what each hub last reported). RPCs `retire_till`, `cancel_till_retire`,
    `support_force_retire_till`, `support_reopen_till`, `hub_report_tills`, `till_sync_overview`.
  - Tests: `supabase/tests/026_till_retire.test.sql` (103), additions to 900 and 910; 055 and 060 use
    `status` instead of `active`. Database total 762.
- `@pos-base/cloud-contract`: regenerated `database.types.ts`; new `TillReportSchema` / `TillReport`
  (`till-report.ts`); push rejection reason `till_retired`. Tests 15.
- Back office devices panel: status per till (Active / Retiring with "waiting for N sales" or "M
  records" / Retired), "Remove till" confirm dialog with the hub's counts, "Keep till", and platform
  admin only "Force retire" and "Reopen" (reason of at least 10 characters). The Active checkbox on the
  till form is gone, so there is no reactivate path. Tests 152.

## 2026-12-09 — orchestrator

- Re-verified round 7 on `r1-build`: core 340, escpos-transport 19, cloud-contract 12, Edge Function
  handlers 78, print helper 133 (+2 skipped), hub 325 (+7 skipped), back office 136, till 353 unit +
  47 e2e, database 631; typecheck, lint and format clean.
- Back office printer form: the field label "IP address" is now "Printer address", since `.local`
  names are accepted too (orchestrator's call). Tests updated.
- Kept the re-pair wrong-code message as written ("This code is for a different till — ask for a code
  for this till in the back office"; orchestrator's call).
- Board round 8 published (`docs/decisions/board/board-r8.json`, `make_r8.py`): recovering a removed
  till's unsent sales, a "No sale" drawer open, and the 5,000-record re-pair cap.

## 2026-12-09 — round 7

- Round 7 fixes started (manager): drawer-opens journaling, re-pair block, private-network printer
  rule, Mac/Chromebook till refusal text. Entries below, one per task.
- Round 7 verified and closed (manager): `graphify update .`; `docs/PROGRESS.md` status rewritten for round 7.
  Gate on `r1-build`: core 340, escpos-transport 19, cloud-contract 12, Edge Function handlers 78, print
  helper 133 (+2 skipped), hub 325 (+7 skipped), back office 136, till 353 unit + 47 e2e, database 631;
  typecheck, eslint and prettier clean.
- Round 7 #2 (re-pair block): hub `/v1/pair` takes an optional `resume { tillId, chain[{seq,hash}] }` (max 5000
  entries, `PairResumeSchema`, `MAX_RESUME_CHAIN`). `pairTill` checks it after the code is validated and BEFORE
  the code is consumed or any token revoked: code for another till -> 403 `pairing_code_wrong_till`; hub chain
  not a prefix of the till's (hub ahead, hash differs at the hub's contiguous seq, hub missing the acknowledged
  prefix, gaps in the chain) -> 409 `journal_mismatch`. Neither counts as a failed attempt. Both added to
  `PairErrorSchema`; `hubContiguous` exported from `journal/cursor.ts`. Tests: `apps/hub/test/pairing-resume.test.ts` (14).
- Round 7 #2 (re-pair block): till. `hubClient` has one optional `onAuthRejected` hook (401 till_revoked /
  unauthorized, 403 wrong_till on any authenticated call, only for the current token) that sets a persisted
  "needs re-pair" flag on the IndexedDB `device` row (`device/repair.ts`, no Dexie version change; loaded at boot).
  The outbox stops (status `needs_repair`, no retry timer, rows and journal untouched) and wakes when the flag
  clears. New full-screen `screens/RepairScreen.tsx` ("This till needs to be paired again", till name from master
  data, count of unsent sale invoices, code input, "Pair till"); `App` shows it instead of everything else.
  `device/pairing.ts` `repair()` sends `resume`, asserts the same till and MIN, reconciles, then stores the new
  token; `pairErrorMessage` covers the two new errors. Tests: `test/device/repair.test.tsx` (17),
  e2e `e2e/repair.spec.ts` (fake hub gained `revokeTill`, `pairRequests`, and `resume` checking).
- Till journals every drawer open (round 7 #1). `drawer.opened` is now appended in the same journal
  append as the `print.result` of a job that carried `kickDrawer` and was confirmed `printed`, on
  the hub path and on the standalone print-helper path (so it works with the hub down). Reason is
  `sale`, `void` (new in core's payload union) or `refund`, with the void/refund's supervisor id.
  An uncertain print records the open only once it is settled as printed (the cashier answers "Yes"
  to "Did it print?", or a supervisor marks the hub job printed), because the kick went out with that
  job; failed, timed-out, "No"/reprint-settled, queued and queue-flushed prints record no open (the flush never kicks late); training and card sales
  never kick, so they record none. The X/Z "Drawer opens" count now reflects real opens. Core
  validation, hub/cloud contracts and EJ text take any reason string, so only the type union
  changed. "No sale" does not exist in release 1 (nothing in `apps/till`), so it was not added;
  the `no-sale` reason stays in core for when it is built. Tests: printer unit tests (sale, void,
  refund via hub and helper; no kick, failed, uncertain, queued), core reading count, system-day
  e2e (Z shows 7 drawer opens; till/hub/cloud chain now 32 events instead of 25), helper-real e2e.
- Test fix (manager): `apps/till/test/screens/reprint.test.tsx` pinned its fixture clock to 2026-12-07 but
  `TransactionsScreen` filters "today" by the wall clock, so two tests failed from 2026-12-08 on. The test now
  fakes `Date` only (`vi.useFakeTimers({ toFake: ['Date'] })`) at the fixture time. No product change.
- Round 7 #4, "Macs and Chromebooks: not in release 1" (no logic change): `isSupportedTill` still
  refuses macOS and ChromeOS (a ChromeOS case added to `apps/till/test/pwa/device.test.ts`). The
  refusal screen now also says "You can still use this device for the back office: sign in to the
  back office in the browser." (`UnsupportedDeviceScreen.tsx`, new `UnsupportedDeviceScreen.test.tsx`).
  Till tests +3.
- Round 7 #3, "Back office refuses it" (private-network printers only): `isPrivateHost` moved from the
  print-helper contract to `@pos-base/core` (`packages/core/src/net/private-host.ts`); the contract
  re-exports it, so the helper's 400 `printer_not_private` rule and tests are unchanged. The back office
  printer form (`PrinterForm.tsx`) refuses anything else with a plain-English reason (the print helper
  on the till can only reach printers on the store's local network; use e.g. 192.168.1.50 or
  printer.local) and does not save; the same message is shown for the database error. Migration
  `20261209000100_printer_host_private.sql` adds `app.is_private_printer_host(text)` (SQL mirror of the
  rule) and a `printers_check_host` trigger raising `printer_host_not_private` on insert or when the host
  changes, so existing rows with public hosts are left alone. Tests: core 339 (+53: the shared case
  table, plus a guard that the SQL test carries the identical table), back office 136 (+12), print-helper
  133 (+2 skipped) unchanged, db 631 (+58: `025_printer_host.test.sql`; `020_stores_tills.test.sql` now
  uses a private host in its port and width checks). The hub's master-data check only requires a
  non-empty host; left as is, because the till already trusts what the cloud stored.

## 2026-12-08 — orchestrator

- Pushed `r1-build` (integration commits c36049d..50ac05f) so work can continue on the desktop.
  Round 7 on the decision board is open; pull `r1-build` and read `docs/PROGRESS.md` first.

## 2026-12-07 — orchestrator (integration review)

- Re-ran every suite after the integration manager finished: core 286, escpos-transport 19,
  cloud-contract 12, Edge Function handlers 78, print helper 133 (+2 skipped), hub 311 (+7 skipped),
  back office 124, till 321 unit + 46 e2e, database 573; typecheck, lint and format clean.
- `docs/PROGRESS.md`: integration marked done with the verified numbers; three open points from
  integration (drawer-opens count, revoked-token retry loop, private-network printer check) moved to
  board round 7 (`docs/decisions/board/board-r7.json`, `make_r7.py`), plus whether Macs/Chromebooks can be tills.

## 2026-12-07 — integration

- Graph: `graphify update .` after the integration work.
- Integration Task 4 (whole-system day): new `apps/till/e2e/system-day.spec.ts` (one serial test, ~20 s): FakeCloud server + the real hub as its own OS process (own SQLite) + the real print helper on 9123 + printer simulator on the private LAN address, the till served by the hub at the production-shaped origin. Drives pairing with the device check, cashier login, shift open, six sales (TAKE OUT cash, SC whole-bill FEAST due 714.28, DINE IN service charge 659.99 by card with reference, a line void then a 54.99 cash sale), a supervisor paid-sale void, a hub-lookup refund (reason DAMAGED), an X reading, `hub.kill()` + two standalone sales through the helper (asserted via `print.result` `via: 'helper'`), `hub.restart()` with outbox drain, shift close, and the Z reading. Asserts the printer's exact 11-document order, byte equality with core `renderBytes(printDocFor(event))` for every job, drawer kicks only for cash, nothing printed twice; the hub SQLite journal equals the till IndexedDB journal (eventId, hash, seq 1..25, `verifyChain`), the hub cursor, the FakeCloud copy, and the stored Z equals core `computeZReading` over the hub journal, the hub's `/v1/reports/reading` and hand arithmetic (gross 3,420.00, net 2,618.55, grand total 0 -> 3,420.00); the EJ ends `CHAIN OK`.
- Integration Task 4 (whole-system day): new `apps/hub/test-support/journal-reader.ts` (`readHubJournal(dataDir, tillId)`, better-sqlite3 `readonly`, exported as `@pos-base/hub/test-support/journal-reader`) with `test/journal-reader.test.ts`; new `apps/till/e2e/fixtures/tillDb.ts` (till journal, outbox count and token from IndexedDB).
- Integration Task 4 (whole-system day): fixed `apps/hub/test-support/system-master.ts` pairing code `7K3M-9QXA` -> `7K3M9-QXA2B`; the till's pairing screen only enables "Pair till" for the real `XXXXX-XXXXX` shape (11 characters).
- Integration Task 4 (whole-system day): product bug fixed in `apps/hub/src/print/render.ts`: the till sends a doc that already ends with the drawer block AND `kickDrawer: true`, and the hub appended a second block, so every cash receipt printed through the hub pulsed the drawer twice (found by the byte comparison). `renderJob` now appends the kick only when the doc has none. Test: `apps/hub/test/print.test.ts` "kicks the drawer once ...".
- Integration Task 4 (whole-system day): product bug fixed in `apps/till/src/screens/TransactionsScreen.tsx`: "Find another till's invoice" showed nothing while a local invoice was selected (the selected invoice won the detail pane); a successful Find now clears the selection. Test: `apps/till/test/screens/TransactionsScreen.test.tsx`.
- Integration Task 4 (whole-system day): found, not changed (needs a product decision): the till kicks the drawer on cash sales, voids and refunds but never journals `drawer.opened`, so the X/Z `Drawer opens` counter prints 0 after a day with six drawer kicks.

- Integration Task 3 (print helper Task 11): new `apps/till/e2e/helper-real.spec.ts` (8 tests, Chromium, real helper on 9123 via `startHelper`, fake hub): device check `present`; `blocked` with the "allow local network access" hint when Chromium's `local-network-access` permission is denied (set over CDP `Browser.setPermission`, `e2e/fixtures/localNetwork.ts`); hub down → cash sale prints one SALES INVOICE with a drawer kick, byte-identical to core `renderBytes(printDocFor(...))`; SC/PWD sale (₱1,000 → ₱714.28) prints the holder name, ID and signature line; `drop_mid_job` → "Did invoice … print?" → No → REPRINT copy without drawer, journal has one `document.reprinted` and `print.result` helper uncertain + printed; training sale prints the banner twice, no drawer; a page from `https://evil.test` cannot print (CORS failure, helper 403); helper stopped → sale queued, reaches the hub without a late drawer kick when it returns.
- Integration Task 3 (print helper Task 11): the till is served at the production-shaped origin `https://h-e2e1.hub.pos.test` through Playwright routing (`e2e/fixtures/productionOrigin.ts`, `serviceWorkers: 'block'`), because the real helper only accepts `https://h-<id>.hub.<domain>` origins and port 443 can't be bound here; helper traffic is not routed. Printer simulator binds the first private IPv4 (`e2e/fixtures/privateNetwork.ts`; the helper refuses loopback); the spec skips without one. `start-helper.ts` now spawns `node --import tsx` (the `tsx` launcher forks, so a signal could leave the helper holding its port); new test proves the port is free after `stop()` and `kill()`. Till dev dependency `@pos-base/escpos-transport`.
- Integration Task 1 (till contracts): `apps/till` now depends on `@pos-base/hub` and `@pos-base/print-helper` (workspace) and `src/contracts.ts` is a pure re-export of `@pos-base/hub/contract` and `@pos-base/print-helper/contract`; no schema is defined in the till any more. Built bundle checked: no `better-sqlite3`, `fastify` or `node:` modules.
- Integration Task 1 (till contracts): `test/guard.test.ts` no longer bans the strings `@pos-base/hub` / `@pos-base/print-helper` outright; it now requires that only `src/contracts.ts` imports them and only through `@pos-base/hub/contract` and `@pos-base/print-helper/contract` (the hub root is the Node server), and that `contracts.ts` contains no `z.` schema.
- Integration Task 1 (till contracts): `sync/hubClient.ts` — the real hub sends one `EventsError` union (conflict, `invalid_event`, `wrong_till`, `till_revoked`), so `classifyHubError` now parses with it and also returns `wrong_till`, `revoked` (401 `till_revoked`) and `unauthorized` (401 `unauthorized`) kinds (classification only; the outbox still treats them as a retryable failure, see report). Print job statuses are rebuilt without `fault: undefined` to fit `exactOptionalPropertyTypes`.
- Integration Task 1 (till contracts): `print/helperClient.ts` uses the helper's real names (`HelperHello`, `HelperPrintResult`, `PrinterStatusResult`, `HelperStatus`) instead of a local `HelperStatus` type.
- Integration Task 1 (till contracts): `print/printer.ts` — the hub answers a refused supervisor resolve with 403 `supervisor_pin_invalid` or 409 `source_not_synced` / `not_reprintable` / `not_resolvable`; the till showed "Couldn't reach the hub" for all of them. It now says what happened (PIN not accepted, sale not yet at the hub, already settled). 3 tests added.
- Integration Task 1 (till contracts): pairing — the hub validates `deviceLabel` to 1-100 characters and answers 400 `invalid_request` otherwise, which the till showed as "Code not recognised". The device name input is now limited to 100 characters and a 400 shows a neutral message. Tests added.
- Integration Task 1 (till contracts): e2e `fakeHub.ts` now matches `apps/hub/src/api`: bearer tokens of 20-128 `[A-Za-z0-9_-]` characters, unknown token 401 `unauthorized` (was `till_revoked`), `/v1/pair` bad body 400 (was 422) and optional 429 `too_many_attempts` (`limited` code), `/v1/events` batch of 0 or over 500 is 400, `/v1/tills/me/events` bad `afterSeq`/`limit` is 400 (was clamped), `/v1/invoices` missing query is 400, `/v1/print` needs a UUID `jobId` (400 `invalid_request`, was 422), 409 `job_id_conflict`, 404 for another till's job, resolve checks the supervisor PIN against the master users (403 `supervisor_pin_invalid`) and only resolves `uncertain`/`failed` jobs (409 `not_resolvable`); a reprint goes `queued` then `printed`. Error bodies are checked against the real error schemas. New e2e test (37 in total).
- Integration Task 1 (till contracts): e2e `fakeHelper.ts` now matches `apps/print-helper/src/server.ts`: 403 `origin_not_allowed` for an origin outside `allowedOrigins` and for a missing Origin on anything but `GET /v1/hello`, 400 `invalid_request` / `printer_not_private` (real `isPrivateHost`), 413 `payload_too_large` over 400 KiB, 404 and 500 bodies are `HelperError`. Default still allows any origin (the e2e till runs on http://localhost, which the real helper refuses); that is the one deliberate difference.
- Integration Task 1 (till contracts): `test/contracts.test.ts` rewritten against the real schemas (UUID `jobId`, strict `PrintDocSchema`, PIN 4-8 digits, `TillCursor` max 100 missing, error unions, helper `jobId` rules, `classifyHubError`, `pairErrorMessage`). Till: 320 unit tests (was 289), 37 e2e (was 36).
- Integration Task 5 (back office <-> cloud): `apps/backoffice` Supabase client is now typed with `Database` from `@pos-base/cloud-contract` (new workspace dependency; `lib/supabase.ts` exports `SupabaseClient`), so `tsc` rejects unknown tables, columns, payload keys and RPC argument names. Generic helpers (`useBusinessRows`/`writeRow` in `menu/menuData.ts`, `useRows` in `stores/storesData.ts`) take a table-name union; their column lists are now exported constants (`MENU_COLUMNS`, `PLU_COLUMNS`, `COLUMNS`).
- Integration Task 5 (back office <-> cloud): fixed `PluEditor` price saving. It used a PostgREST `upsert` on `plu_prices`, which sets `plu_id`, `business_id` and `level` on conflict, but the database grants the back office `update (price)` only, so every price edit would fail with "permission denied". It now inserts new levels and updates `price` of changed levels. Tests updated, one added.
- Integration Task 5 (back office <-> cloud): fixed `StoreForm`. It sent `address: null` when the address was blank, but `stores.address` is `text not null` (and printed on the receipt). The address is now required in the form and sent trimmed.
- Integration Task 5 (back office <-> cloud): new `apps/backoffice/src/test/dbContract.integration.test.ts` (6 tests, skipped without a local PostgreSQL) runs the back office's exact reads, writes, named-argument RPC calls (`app_whoami`, `create_business(p)`, `import_plus(p_business, p_rows)`, `issue_till_pairing_code(p_till)`, `can_set_staff_pin(p_staff)`) and column lists as an `authenticated` owner and platform admin on the real migrated schema, so grants, RLS and constraints are checked. No migration was needed.
- Integration Task 2 (hub e2e uses the real print helper): new `apps/print-helper/test-support/start-helper.ts` (`startHelper({port?, hubDomain, dataDir?}) -> {port, url, origin, dataDir, stop, kill}`) spawns the helper from source with tsx on a free port, waits for `/v1/hello`, cleans up its temp data dir; exported as `@pos-base/print-helper/test-support`, with `test/start-helper.test.ts` (print-helper 132 + 2 skipped) and `test-support` added to its tsconfig.
- Integration Task 2 (hub e2e uses the real print helper): `apps/hub/test/e2e.test.ts` starts one real helper per till; `HelperStandIn` (and its `TODO(P4)` comments) replaced by `HelperClient` in `apps/hub/test-support/till-client.ts`, which POSTs base64 bytes to `/v1/print` with the hub origin via `node:http`. Printer simulators bind to the machine's first private IPv4 (the helper refuses loopback) and master data points to them; the test skips with a notice when no private IPv4 exists. All assertions kept (byte identity, `duplicate: true` on a repeated jobId, helper `print.result`s in the merge); hub 307 + 7 skipped, e2e about 0.7 s.
- Integration Task 4 (system e2e, hub side): new `apps/hub/test-support/fake-cloud-server.ts` (`startFakeCloudServer({master?, port?, cloud?}) -> {url, port, cloud, stop()}` hosts a `FakeCloud` over HTTP, one JSON POST per `CloudClient` method; `RemoteCloud implements CloudClient` calls it, errors round-trip as `CloudUnavailableError` / `CloudRejectedError` (with status) / `CloudAuthRevokedError`, an unreachable server is `CloudUnavailableError`, snapshots and releases travel base64).
- Integration Task 4 (system e2e, hub side): `test-support/hub-process.ts` runs the real `startHub` (plain HTTP, `RemoteCloud`, ACME that never issues with huge retry delays, `clockSynced` true, hub id `hub-sys`); `test-support/system-hub.ts` (`startSystemHub({dataDir, port?, tillDistDir, cloudUrl, env?}) -> {port, url, pid, logs(), stop(), kill(), restart()}`) spawns it with `node --import tsx` (not the `tsx` launcher, which forks and would survive SIGKILL holding the port). `test-support/system-master.ts` (`systemMaster({printerHost, printerPort})`) is core's sample master plus a P1,000.00 PLU `FEAST`, validated with `validateStoreMasterData`. Hub `package.json` exports these under `@pos-base/hub/test-support/*`. Sync-up needed no override: it is kicked on every stored batch.
- Integration Task 4 (system e2e, hub side): new `test/system-hub.test.ts` (2 tests): RemoteCloud error mapping, and a real hub process that serves the till, pairs, ingests 3 events, is SIGKILLed, restarts on the same port and dir, takes 2 more, and the fake cloud holds all 5 exactly once. Hub 309 + 7 skipped; no hub bug found.

## 2026-12-07 — orchestrator

- Merged the till workstream into `r1-build`. `packages/daylight`: the till's version kept (the
  cloud's was a placeholder). Fixed merge leftovers: duplicate keys in `eslint.config.js`; Prettier
  run over `apps/till` (49 files were unformatted). Verified after merge: till 289 unit tests and
  36 Playwright e2e tests; back office 117; every other package unchanged; typecheck, lint and
  format clean.
- Fixed a typecheck error the hub/cloud integration left in `apps/hub/test/supabase-cloud.test.ts`
  (`RequestInfo` isn't in the hub's TS lib; now `string | URL | Request`). Verified: hub 307 tests
  (+7 skipped), root `corepack pnpm typecheck` and lint clean.
- Hub and cloud integration. `apps/hub` now imports `HubCredentials`, `PushResult` and
  `MasterDataResponse` from `@pos-base/cloud-contract` (workspace dependency added); the local
  `apps/hub/src/cloud/types.ts` is deleted. The cloud answers a revoked or replaced hub with 403
  `not_a_hub` (Postgres 42501), so `classifyCloudError` now treats that exactly like 401 (sync
  stops, selling continues, one `cloud_auth_revoked` alert); any other 403 stays a plain rejection.
  The `hub-address` function's 403 is mapped the same way. RPC alignment with
  `supabase/migrations`: `PushResult.reason` is now only `chain_break|wrong_store|unknown_till|invalid`
  (no free text) and a conflict carries no reason; `hub_latest_release` also returns
  `minHelperVersion` and raises `release_not_found` (P0002) for an unknown channel, which the hub
  maps to "no release"; `hub_fetch_events` returns a non-null `next` after any full page, so one
  empty final page is normal (restore already handles it). `FakeCloud` follows the contract:
  typed reject reasons and `revoke()` answers 403 `not_a_hub` (or 401 with `revoke(401)`). New
  tests: `apps/hub/test/supabase-cloud.test.ts` plus 401/403 cases in sync-up, sync-down and
  fake-cloud tests. Root `build` and `typecheck` scripts call `corepack pnpm -r ...` so they run
  where pnpm is only available through corepack.
- Merged the cloud and back-office workstream into `r1-build`. Verified after merge: database
  tests 573 in 16 files (cross-tenant matrix 203) on local PostgreSQL with no test databases left
  behind; Vitest core 286, escpos-transport 19, Edge Function handlers 78, cloud-contract 12,
  back office 117, print-helper 131 (+2 skipped), hub 296 (+7 skipped); typecheck and lint clean.
- Merged the hub and print-helper workstreams into `r1-build`. `packages/escpos-transport`: the
  hub's version kept (both workstreams wrote one); the shared printer simulator gained a `host`
  option and drains queued bytes before recording a slow-mode job, which fixed the print helper's
  concurrent-duplicate test. Verified after merge: core 286, escpos-transport 19, print-helper
  131 (+2 skipped), hub 296 (+7 skipped); typecheck and lint clean. Graph rebuilt.
- Orchestrator's call on the hub's open choice: the release bundle esbuilds the hub and core into
  one `app/main.js` (simplest to ship and update; core stays TypeScript source in the repo).
- Print helper Task 11 (till ↔ helper end-to-end) runs after the till merges.

## 2026-12-07 — hub

- Merge: shared `packages/escpos-transport/test-support/printer-sim.ts` now serves hub and print helper. Added a `host` option (default 127.0.0.1, API otherwise unchanged); in slow mode the socket-close handler now processes still-queued bytes before recording the job, so a slow job is no longer lost (fixed print helper "same jobId twice concurrently"). Tests: core 286, escpos-transport 19, print-helper 131 (2 skipped), hub 296 (7 skipped).
- Graph: `graphify update .` after the hub build (2,133 nodes, 6,585 edges).
- Hub review fixes: the durability test now checks stored ⊆ acknowledged ∪ in-flight (the old "at most 20 unacked" bound was wrong across cycles because a till resumes above `hubContiguousSeq`; it failed one run with 24 — no acknowledged event was ever lost); `test/helper-route.test.ts` parses with `HelperInfoSchema` instead of `any`; `src/release/manifest.ts` imports `ReleaseManifest` from `ops/verify-release.ts` instead of redefining it; prettier on `snapshot.ts`. Whole repo: 601 tests pass (7 skipped), typecheck and lint clean; `test:slow` 3/3 runs pass.
- Hub Task 27 (Print helper downloads and minimum version): `GET /v1/helper` (`src/api/routes/helper.ts`) returns `HelperInfo` from the running release `manifest.json` (`src/release/manifest.ts`; `{minVersion: 0.0.0, downloads: []}` on a dev box); `/downloads/<file>` served from the release `downloads/`, traversal attempts now 404; `startHub` loads the manifest from `POS_HUB_RELEASE_DIR` and feeds `minHelperVersion` to `GET /v1/time` and the download links to the `/hub` page. Tests: `test/helper-route.test.ts` (7).
- Hub Task 26 (LAN end-to-end test): `apps/hub/test-support/till-client.ts` (`HubHttp`, `TillClient` minting events and invoices with core, `HelperStandIn`) and `test/e2e.test.ts`: the real hub (`startHub`) over HTTPS with a test certificate, `FakeCloud`, two printer simulators and two scripted tills — pairing with back-office codes, master data to tills, 3 sales printed through the hub with drawer kicks (bytes equal to the hub renderer), hub stopped, 20 standalone sales per till printed through the helper (byte-identical to what the hub renders, duplicate jobId not reprinted), hub restarted, merge with `print.result via helper`, cloud has every event once, cursors `cloudAckedSeq` = max seq, Z recomputed by `/v1/reports/reading` equals each till Z. Simulated: the print helper is an in-process stand-in that forwards core-rendered bytes with `sendRaw` (`TODO(P4)` to use `apps/print-helper` when it lands); the outage is a graceful stop (SIGKILL is covered by the durability test).
- Hub Task 25 (Self-updater with automatic rollback): `apps/hub/ops/updater/updater.ts` `checkAndApply` + `pos-hub-updater check|apply [--force]|rollback` — newer release from the cloud is downloaded, signature- and manifest-verified and unpacked (even outside the window, reused next run); the swap waits for the update window, no ingest or print in the last 10 min and no open shift in the journal; then snapshot, atomic `current` symlink swap, restart, `/readyz` polled up to 60 s; on failure swap back, restart, `update_rolled_back` alert and the version is marked failed; keeps the last 3 releases. Verify failures leave everything unchanged and raise `update_verify_failed`. Tests: `test/updater.test.ts` (14, real signed bundles in a temp root; `systemctl restart`, the HTTPS readyz probe and a real power cut mid-swap were only faked).
- Hub Task 24 (Installer and runbook): `apps/hub/ops/install.sh <bundle> [--no-systemd] [--no-users] [--root DIR] [--pubkey PEM]` — checks the ed25519 signature with OpenSSL 3 before writing anything, reads the version from the manifest without running bundle code, installs to `/opt/pos-hub/releases/<ver>` with an atomic `current` symlink, `/var/lib/pos-hub` 0700, `/etc/pos-hub/hub.json` only if absent, systemd units, chrony, ufw (80/443/22 from RFC1918 only), prints the ext4 `commit=5` note; a rerun reports "already installed" and changes nothing. `build-release.ts` now ships the systemd units in `systemd/`. `apps/hub/docs/hub-install.md`: setup-team runbook (BIOS power-on after AC loss, SSD power saving, fixed DHCP leases, DNS-rebinding exception, `pos-hub pair`, printers and pairing codes, hub address (domain to be confirmed), print helper install, restore + re-pair, purge policy: hub and cloud never delete journal events). Tests: `test/install.test.ts` (7 on this Mac with `--no-systemd --no-users`; the ubuntu:24.04 container test for ownership is skipped — no Docker; apt/ufw/systemctl/useradd never run).
- Hub Task 21 (Status endpoint and status page): `apps/hub/src/status/{status,page}.ts`, `src/api/routes/status.ts` — `GET /v1/status` (contract `StatusResponse`: cert expiry, clock sync, cloud pending/last ok/last error, printers incl. `needs_attention` fault via new `PrintQueue.printerStates()`, tills with cursor, open gaps, skew and `skewWarning` over 120 s, open alerts), `GET /hub` (no-JS HTML page: hub address link, red banner when the clock is not synchronised, certificate warning under 14 days, alerts incl. `cloud_auth_revoked`, pairing help, helper downloads; every string escaped, no secrets), `GET /readyz` (503 until migrations are current). Wiring: `buildServer` registers print, report, status and till-static routes; `src/app.ts` `startHub` composes DB, cloud (unclaimed hub serves only `/hub` and `/healthz`), print queue with restart recovery, sync up/down, gap monitor, LAN-IP watch, HTTPS with renewal hot-swap and the port-80 redirect, graceful stop; `main.ts` uses it with SIGTERM handling. First boot without a certificate: serves plain HTTP for the setup team and retries the certificate with backoff, then exits so systemd restarts into HTTPS. Tests: `test/status.test.ts` (15), `test/app.test.ts` (3).
- Hub Task 23 (Release bundle build and signing): `apps/hub/ops/build-release.ts` (`buildRelease` → `pos-hub-<ver>-linux-x64.tar.zst` with `bin/pos-hub`, `bin/pos-hub-updater`, `node/`, `app/`, `till-dist/`, `downloads/` (three print helper artifacts), `migrations/` (also copied to `app/src/db/migrations` where the compiled hub looks), `manifest.json` with per-file sha256 and helper entries; detached ed25519 `.sig` over the tarball sha256; CI steps documented in the file), `ops/verify-release.ts` (`verifyRelease`: signature first → `SignatureError`; rejects absolute/`..` tar entries; manifest sha / unlisted files / missing helpers → `ManifestError`), `ops/release-key.ts` (dev placeholder public key; production uses the CI key). Scripts `release:build` and `test:slow`. Tests: `test/release.test.ts` (7) with fake till and helper artifacts — the real Node linux-x64 binary, the linux better-sqlite3 build and the till/helper builds were not exercised on this Mac.
- Hub Task 17 (Power-cut durability test): `apps/hub/test/durability.test.ts` + `test-support/ingest-child.ts` (child process runs the real server stack on a temp data dir; the parent SIGKILLs it at a seeded random moment and restarts it, 25 cycles). After every kill: `openDb` passes `quick_check`, every acknowledged event is stored, stored ⊆ sent, seqs contiguous and `verifyChain` ok; a print job killed while `sending` comes back `uncertain`. Gated by `POS_HUB_SLOW` (`pnpm --filter @pos-base/hub test:slow`); local run: 2/2 passed, about 2,800 acknowledged events, zero lost, about 11 s.
- Hub Task 16 (Standalone merge and gap monitoring): `apps/hub/src/journal/gaps.ts` (`scanGaps`, `reconcileGapAlerts` — one open `till_gap` alert per till for gaps older than 10 minutes, cleared once filled — and `startGapMonitor`, every minute). Merge is the ingest path itself. Tests: `test/merge.test.ts` (7): a till pushes 1–10, sells 11–60 standalone (training, helper `print.result`, `reading.z` at 40 computed by core), then pushes them back in reverse chunks of 7 over HTTP → contiguous to 60, chain verified, the fake cloud receives each event exactly once; two tills merging interleaved; events made under an older master version stored byte-identical; gap alert raised at 11 min and cleared when filled.
- Hub Task 19 (Hub claim and restore onto a replacement box): `apps/hub/src/pairing/claim.ts` (`claimHub`: claim code → sign in once as the hub Auth user → `secrets/hub.json` written atomically at 0600 (chown poshub when root) → `hub` section in config; nothing written if sign-in fails; no secret in config or logs), `src/backup/restore.ts` (`restoreFromCloud`: refuses a non-empty journal, pages `fetchEvents` inside one transaction through the normal chain checks with `source=restore`, marks events cloud-acked, verifies every till is contiguous from 1, rolls back to empty with `RestoreIntegrityError` on any break, then pulls master), CLI `pos-hub pair|restore|status` in `src/cli.ts` (restore checks the DB is empty before spending the claim code; tills must be re-paired with fresh codes). `FakeCloud.seedEvents` for tests. Tests: `test/restore.test.ts` (13; 3 tills × 4,000 events restore in about 1 s).
- Hub Task 8 (Time, events, cursor, events-page, master and invoice-lookup routes): `GET /v1/time` (no auth; `clockSynced` from a cached `timedatectl` probe in `src/time/clock.ts`, false when unavailable), `POST /v1/events` (ingest; 403 wrong_till / 409 conflicts / 422 invalid_event; answered only after commit), `GET /v1/tills/me/events` (seq order, at most 1000, `nextAfterSeq`), `GET /v1/invoices` (an invoice of any till in the store plus its voids/refunds from any till; indexed by document number); `007_till_seen.sql` (`till_seen` last-seen and signed skew per till, plus the invoice index), `src/journal/{query,seen}.ts`; all routes wired into `buildServer` and `main.ts`. Tests: `test/routes-events.test.ts` (17; every response parsed with the contract schemas).
- Hub Task 20 (BIR reports from the journal): `apps/hub/src/reports/{reading,ej,voids,journal}.ts` and `src/api/routes/reports.ts` — `GET /v1/reports/reading` (X/Z re-computed with core `computeXReading` / `computeZReading`; for a stored `reading.z` the recomputation is compared with it, counters included), `GET /v1/reports/ej` (core `renderJournalText`, training marked, ends `CHAIN OK` / `CHAIN BROKEN AT <seq>`), `GET /v1/reports/voids` (live `invoice.voided` / `line.voided` / `refund.issued` with supervisor ids; training excluded), `POST /v1/reports/reading/print` (REPRINT via core `printDocFor` through the print queue); all behind `X-Supervisor: <userId>:<pin>`; LAN-only ops routes. X covers events since the last Z up to the requested business date. No report arithmetic in hub code. Tests: `test/reports.test.ts` (11).
- Hub Task 14 (Sync-up worker): `apps/hub/src/sync/up.ts` `startSyncUp` — pushes unacked events in batches of 500 in `(till_id, seq)` order, acks accepted + duplicate, parks conflict/rejected in `cloud_parked` (`006_sync.sql`) with a `cloud_rejected` alert so the rest keep flowing, retries a `chain_break` until its predecessor is acked, backs off with `nextDelayMs` on outage / whole-batch 4xx / no progress, stops with a `cloud_auth_revoked` alert when the hub credential is revoked (tills keep ingesting). `FakeCloud.rejectEventOnce` added. Tests: `test/sync-up.test.ts` (12, against the fake cloud).
- Hub Task 9 (Serve the till PWA at the hub's real HTTPS address): `apps/hub/src/static/serve-till.ts` (till PWA from disk with `no-cache` for index/sw/manifest/downloads and immutable `assets/*`, SPA fallback except `/v1`, `/hub`, `/healthz`, `/readyz` which get JSON 404, traversal-safe paths), `src/tls/cert.ts` (`loadOrRequestCert` / `scheduleRenewal`: P-256 key + CSR for `h-<hubid>.hub.<domain>`, ACME DNS-01 through an injectable `AcmeClient` with the TXT record published via `cloud.setAcmeTxt` and cleared after; renews under 30 days; on failure keeps serving the old cert and raises `cert_expiring` under 14 days; `acmeClientAdapter` for Let's Encrypt via acme-client), `src/tls/lan-ip.ts` (`setLanIp` at boot and on change), `src/tls/redirect.ts` (port 80 → HTTPS). Domain stays a config placeholder (round 5: Cloudflare, domain not given). Tests: `test/static.test.ts` (7), `test/tls.test.ts` (11) with openssl-made certs and a fake ACME — real Let's Encrypt issuance not exercised.
- Hub Task 11 (TCP transport, persistent print queue, render): `@pos-base/escpos-transport` gains `sendRaw` (3 s connect / 10 s write timeouts; success only on a clean close; `bytesWritten` tells callers whether a retry is safe) and `queryStatus` (DLE EOT 1/2/4 → paper_out / cover_open / offline / timeout); the simulator's `drop_mid_job` now resets the connection so a dropped job is never seen as success. Hub: `004_print.sql` (`print_jobs`), `src/print/queue.ts` (`PrintQueue` — idempotent on `jobId`, one serial worker per printer, status check before send, `needs_attention` re-polled and auto-continued, retry with backoff only when nothing was written (max 10 min → `failed`), partial write → `uncertain`, `sending` at restart → `uncertain`, `resolve` reprint/mark_done only from uncertain/failed; reprints never kick the drawer), `src/print/render.ts` (core `renderBytes`, byte-identical to what the helper prints), `src/print/reprint.ts` (core `printDocFor(..., {reprint: true})` from the journal; `source_not_synced`), routes `POST /v1/print`, `GET /v1/print/:jobId`, `POST /v1/print/:jobId/resolve` (supervisor PIN). Note: `sendRaw` reports bytes accepted by the kernel, so a printer dropping after 64 bytes reports `bytesWritten > 0` rather than exactly 64. Tests: `packages/escpos-transport/test/send.test.ts` (10), `apps/hub/test/print.test.ts` (16, against the simulator).
- Hub Task 7 (Till pairing with back-office codes, token auth): `003_pairing.sql` (`till_tokens`, `used_pairing_codes`, `pair_attempts`), `apps/hub/src/pairing/tills.ts` (`pairTill` — core `pairingCodeHash` against master `tillPairing`, expired / invalid / used codes, one-time use, re-pairing revokes the till's old tokens, 32-byte token stored only as SHA-256, more than 10 failures per IP in 10 min → 429; `verifySupervisorPin` — core `verifyPin`, supervisor/manager only, 5 wrong PINs → 5-minute lockout), `src/api/auth.ts` (`makeRequireTill` → 401 `unauthorized` / `till_revoked`), routes `POST /v1/pair` and `GET /v1/tills/me/cursor`. No manager-PIN pairing path. Tests: `test/pairing.test.ts` (16).
- Hub Task 15 (Sync-down worker and `/v1/master`): `005_master.sql` (`master_snapshots`, last 10 kept), `apps/hub/src/master/store.ts` (`saveStoreMaster` validated with core `validateStoreMasterData`, never goes backwards, whole snapshot per version so tills never see a half-applied price change; cached `latestStoreMaster`, `getTill`, `printerForTill`, `getUser`, `pairingEntries`), `src/sync/down.ts` (`startSyncDown`: pull at start then every 60 s, backoff while offline, `master_invalid` alert keeps the old version, `cloud_auth_revoked` stops pulling), `src/api/routes/master.ts` (`GET /v1/master?since=` → core `tillSnapshot`, 304 when unchanged, 503 before the first pull), `src/api/till-request.ts` (`req.till` typing). Tests: `test/sync-down.test.ts` (10).
- Hub Task 18 (Nightly snapshot backup): `apps/hub/src/backup/snapshot.ts` (`takeSnapshot` via bound `VACUUM INTO ?` to `snapshots/hub-YYYYMMDD-HHmm.sqlite`, `pruneSnapshots` keeps newest 7, `uploadWithRetry` retries only when the cloud is unavailable, raises `snapshot_upload_failed` and keeps the file on failure, clears it on success; `runSnapshotCommand`), `src/cli.ts` (`pos-hub snapshot`, injectable deps; cloud skipped while the hub is unclaimed), `ops/systemd/pos-hub-snapshot.{service,timer}` (daily 04:00, persistent). Tests: `test/snapshot.test.ts` (14, incl. a snapshot taken while a second connection keeps writing passes `quick_check`).
- Hub Task 5 (Idempotent ingest with chain and sequence checks): `apps/hub/src/journal/ingest.ts` `ingestEvents(db, auth, events, now, {source, onStored})` — one transaction per batch, core `validateEvent` for shape + hash (hub never hashes itself), `wrong_till`, `duplicate` on same id + hash, `event_conflict` / `seq_conflict` with an alert written after the rollback so it survives, chain checks against stored neighbours (`chain_break`), results in request order. `src/journal/cursor.ts` `tillCursor` (`hubContiguousSeq`, `cloudAckedSeq`, first 100 `missing`; contract `TillCursor` type) and `refreshGaps` (`till_gaps`, capped at 10,000 rows per till). `test-support/fixtures.ts` (`chainFor`, `authFor`, `freshDb`). Tests: `test/ingest.test.ts` (20).
- Hub Task 6 (HTTP contract `@pos-base/hub/contract`): `apps/hub/contract/index.ts` — zod schemas + inferred types for every §1 request/response (`TimeResponse`, `PairRequest`/`PairResponse`/`TillIdentity`/`PairError`, `EventsRequest` (≤500)/`EventsResponse`/`EventsError`, `TillCursor`, `TillEventsPage` (≤1000), `MasterResponse`, `InvoiceLookupResponse`, `PrintRequest`/`PrintJobStatus`/`PrintJobState`/`PrintResolveRequest`, `HelperInfo`, `StatusResponse`, `ApiError`, `HUB_API_VERSION`). Events and snapshots are validated through core `validateEvent` / `validateMasterData`; `PrintDocSchema` is compile-time checked against core `PrintDoc`; domain types are re-exported from core, never redefined. Addition beyond §1: `StatusResponse.tills[].skewWarning` and `StatusResponse.alerts` (for Task 21). apps/hub now depends on `@pos-base/escpos-transport` (`PrinterFault`). Tests: `test/contract.test.ts` (7). Till and print-helper workstreams import this module.
- Hub Task 12 (Cloud client + fake): `apps/hub/src/cloud/client.ts` (`CloudClient`, `CloudUnavailableError` / `CloudRejectedError` / `CloudAuthRevokedError`, pure `classifyCloudError`), `src/cloud/supabase.ts` (`createSupabaseCloud` — signs in as the hub's own Supabase Auth user from `${dataDir}/secrets/hub.json`, refused unless mode 0600; RPCs `hub_masterdata` / `hub_push_events` / `hub_fetch_events` / `hub_till_cursors` / `hub_latest_release`, Edge Functions `hub-credential` (claim, apikey only) and `hub-address`, storage `hub-snapshots` / `hub-releases`; no custom JWT or hub key), `src/cloud/types.ts` (`HubCredentials`, `PushResult` defined locally until `@pos-base/cloud-contract` lands — deviation), `test-support/fake-cloud.ts` (`FakeCloud`: idempotent by event id, conflict on a different hash, `setOnline`, `failNext`, `revoke`, `rejectEvent`, call counters, master/claim/release seeding). Tests: `test/fake-cloud.test.ts` (15 + 1 live Supabase smoke test skipped unless `SUPABASE_TEST_URL` is set).
- Hub Task 4 (Journal schema, append-only enforcement): `apps/hub/src/db/migrations/002_journal.sql` — `events` (snake_case of the core envelope, `seq` with `UNIQUE(till_id, seq)`, `body` = canonical JSON, `source` till|restore, CHECKs on seq/training/source), `event_cloud_ack`, `till_gaps`, `alerts`; triggers `events_no_update` / `events_no_delete` abort with `journal is append-only`. Tests: `test/journal-schema.test.ts` (8, incl. no `till_seq` / `business_day` columns anywhere).
- Hub Task 3 (SQLite open, pragmas, migration runner): `apps/hub/src/db/open.ts` (`openDb`: WAL, `synchronous=FULL`, foreign keys, 5 s busy timeout, `quick_check`, `DbCorruptError` also for SQLITE_NOTADB/CORRUPT; `MIGRATIONS_DIR`; `Db` type), `src/db/migrate.ts` (`migrate` — sorted files, one transaction each; `currentMigrations` for /readyz), `001_init.sql` (`schema_migrations`). `main.ts` opens and migrates `${dataDir}/hub.sqlite` and exits 78 on a corrupt DB. Tests: `test/db.test.ts` (5, incl. the expand-only guard failing on DROP/RENAME in any migration).
- Hub Task 22 (systemd units): `apps/hub/ops/systemd/pos-hub.service` (User poshub, Restart=always/2 s, no start limit, `RestartPreventExitStatus=78` so a corrupt DB does not hot-loop, CAP_NET_BIND_SERVICE, ProtectSystem=strict with `/var/lib/pos-hub` and `/etc/pos-hub` writable, NoNewPrivileges, after network-online + time-sync), `pos-hub-updater.service` (oneshot, root) and `.timer` (hourly, 15 min random delay, persistent). Tests: `test/systemd.test.ts` (16 + 3 `systemd-analyze verify` tests that skip where systemd is absent — skipped on this Mac; no CI config exists yet).
- Hub Task 10 (`packages/escpos-transport` printer simulator): new `@pos-base/escpos-transport` package (exports `.` with `PrinterFault`, and `./test-support`); TCP printer simulator with modes ok / paper_out / cover_open / refuse / blackhole / drop_mid_job / slow, answering `DLE EOT n` status queries (baseline 0x12; cover open n=2 → 0x16; paper out n=4 → 0x72) and splitting the stream into jobs; `decodeEscPos` for core byte vocabulary; `pnpm printer-sim` CLI prints decoded receipts. Deviation: `setMode` returns a Promise (switching in/out of `refuse` re-listens on the same port). Core is a dev dependency only. Tests: `test/printer-sim.test.ts` (9).
- Hub Task 13 (Backoff utility): `apps/hub/src/sync/backoff.ts` `nextDelayMs(attempt, rand, base 1000, cap 300000)` full jitter; RangeError on negative/non-integer attempts. Tests: `test/backoff.test.ts` (25).
- Hub Task 2 (Config loader): `apps/hub/src/config.ts` — zod-validated `loadConfig(env, file)` (env > file > defaults; data dir `/var/lib/pos-hub`, ports 443/80, till dist and downloads under `/opt/pos-hub/current`, update window 02:00–05:00, channel `stable`; strict file keys), `ConfigError` with the failing `field`, atomic `saveHubSection` for Task 19; cloud keys stay out of this file. `main.ts` reads its port from config. Tests: `test/config.test.ts` (10).
- Hub Task 1 (Scaffold `apps/hub`): `@pos-base/hub` package (Fastify 5, better-sqlite3, zod, pino, undici, supabase-js, acme-client; exports `.` and `./contract`), `buildServer(deps)` with `GET /healthz`, pino logger, `main.ts` entry guarded so imports do not listen, empty `contract/index.ts`. Tests: `test/health.test.ts` (2).

## 2026-12-07 — print helper

- Print helper Task 11 (till ↔ real helper end-to-end): not started — needs till T15, T22, T23, which are not on this branch.
- Print helper (manager review): printer simulator `slow` mode now answers `DLE EOT` status queries (it waited for a full 32-byte chunk and never answered the 9-byte query); test added in `packages/escpos-transport/test/send.test.ts`.
- Print helper Task 12 (Setup-team runbook): `apps/print-helper/docs/install.md` created; plain setup instructions for Windows/Linux/Android, matched exactly to the installer scripts (Windows: `powershell -ExecutionPolicy Bypass -File install.ps1`, Linux: `bash install.sh --binary ./pos-print-helper-linux-x64`, Android: prompt order and text from MainActivity); troubleshooting table (absent, blocked, outdated, printer faults), printer status meanings (printed, failed, uncertain), log file locations per OS; download section notes that scripts must be offered alongside binaries; link to `apps/hub/docs/hub-install.md` pending (hub Task 24); reviewer step pending (Windows PC and Android tablet to follow and fix gaps). No code tests.
- Print helper Task 7 (PC installers, start at logon, uninstall): `apps/print-helper/install/linux/{install.sh,uninstall.sh,pos-print-helper.service}` (no root: binary to `~/.local/bin/pos-print-helper`, user unit `Type=simple`, `Restart=always`, `RestartSec=2`, `NoNewPrivileges=yes`, `WantedBy=default.target`; files copied only when `cmp -s` says they differ, atomic rename; `loginctl enable-linger` with a clear warning and no abort if it needs polkit; `systemctl --user enable --now`, restart only when the binary changed; polls `/v1/hello` up to 10 s; flags `--binary`, `--no-systemd` (files only, implies skip verify), `--skip-verify`; uninstall keeps `~/.local/state/pos-print-helper/logs`). `install/windows/{install.ps1,uninstall.ps1}` (PowerShell 5.1, no admin: exe to `%LOCALAPPDATA%\pos-print-helper\`, replaced only when `Get-FileHash` differs and after stopping the task; Scheduled Task "POS Print Helper" at logon of the current user, Interactive/Limited, restart 3 x 1 min, no time limit, `-MultipleInstances IgnoreNew`, `-Force` so re-runs replace it; launched through `wscript.exe //B` and a one-line VBS wrapper so no console window shows; polls hello 10 s, non-zero exit on failure; uninstall unregisters, deletes exe and wrapper, keeps `logs`). CI: jobs `install-linux` (dry-run test plus an optional `continue-on-error` real `systemctl --user` run) and `install-windows` (install, hello, reinstall, uninstall, assert no task) in `print-helper.yml`. Tests: 7 in `test/install.test.ts` (5 Linux dry-run, 1 bash -n, 1 Windows script content check; 131 pass + 2 gated skipped in the package); the Linux dry run executed here on macOS bash; the systemd path, the PowerShell scripts and both CI jobs NOT run here (no systemd, no pwsh, no Docker); shellcheck not installed.
- Print helper Task 10 (Android start on boot, stay alive, signed release APK): written, NOT compiled or run (no JDK/Gradle/Android SDK here); only the Node manifest script was run (4 `node --test` tests pass, plus a CLI run on a dummy APK). `BootReceiver` + `BootPolicy` (BOOT_COMPLETED and MY_PACKAGE_REPLACED start the foreground service; not exported; LOCKED_BOOT not used), `HelperService.onTaskRemoved` schedules an inexact restart alarm (START_STICKY already there), `FirstRunPrompts` (ask-once rules, `PromptStore` seam) used by `MainActivity` for the notification permission and "ignore battery optimisations" with an explanation dialog each, `HelloProbe` extracted from `MainActivity`. `app/build.gradle.kts`: versionName from `apps/print-helper/package.json`, versionCode major*10000+minor*100+patch, `signingConfigs.release` from `POS_ANDROID_KEYSTORE`/`_PASSWORD`/`POS_ANDROID_KEY_ALIAS`/`_KEY_PASSWORD` (env or -P; unsigned if absent), R8 on with `proguard-rules.pro`, `releaseApk` Copy task to `apps/print-helper/dist/pos-print-helper.apk`, androidTest deps, `android.useAndroidX=true`. `ci/add-apk-to-manifest.mjs` (+ test) adds the android entry `{ platform, file, sha256, size }` to `dist/manifest.json` (creates it if missing). `ci/reboot-check.sh`, `ci/run-device-tests.sh`; workflow `print-helper-android.yml` gains `device-tests` (instrumentation + reboot on an API 34 emulator) and `release` (tags `print-helper-v*` or manual; fails on a tag if signing secrets or `POS_HUB_DOMAIN` are missing; uploads APK + manifest). Tests written: JUnit 5 `FirstRunPromptsTest` (5), `BootPolicyTest` (2); instrumentation `ServiceLifecycleTest` (5); Node 4.
- Print helper Task 6 (PC single-file build, Node SEA): `apps/print-helper/build/build-sea.ts` (`build:sea --target win-x64|linux-x64|darwin-arm64|darwin-x64 [--hub-domain d] [--manifest-only]`; esbuild bundles `src/cli.ts` to CJS node22 with `__POS_HUB_DOMAIN__` from `--hub-domain` / `POS_HUB_DOMAIN`, loud warning when it falls back to `example.invalid`; `node --experimental-sea-config` blob from `build/sea-config.json` with `useCodeCache` and `useSnapshot` false; downloads the official Node binary of exactly `process.version`, verifies `SHASUMS256.txt`, caches in `.cache/node/`; postject into a copy; darwin targets are dev-only (macho segment `NODE_SEA`, codesign remove then ad-hoc sign, not in the manifest); Linux binary is `strip --strip-debug`ed when built on Linux to stay under 120 MB), `dist/manifest.json` `{ version, hubDomain, nodeVersion, files: [{ platform, file, sha256, size }] }` merged per target (the APK entry from Task 10 uses the same shape), `build/sign-windows.ps1` (signtool, PFX from `WINDOWS_CERT_PFX_BASE64` / `WINDOWS_CERT_PASSWORD`, timestamp, verify, skips when the secret is absent). `src/cli.ts` no longer uses top-level await (CJS). CI: jobs `build-linux` and `build-windows` in `print-helper.yml` (gated build test, release build with `vars.POS_HUB_DOMAIN`, sign and re-hash on Windows, upload artifacts). Root `eslint.config.js` now ignores `**/dist` and `**/.cache`. Tests: 7 added (5 helper tests always, 2 gated by `PRINT_HELPER_BUILD_TEST=1`: build, size < 120 MB, manifest sha256, then the 18-case conformance suite against the running binary). Run locally on macOS (darwin-arm64 binary, 112.2 MB): all pass. Linux and Windows binaries cross-built on macOS (125.0 MB unstripped, 87.2 MB) but NOT run; the CI jobs have not run yet.
- Print helper Task 5 (Contract conformance suite): `apps/print-helper/conformance/helper.conformance.ts` runs over HTTP against any helper: `HELPER_URL` (unset = the TS helper started in-process on an ephemeral port, temp data dir, hub domain `example.invalid`), `HELPER_HUB_ORIGIN`, `PRINTER_HOST_FOR_HELPER` (default: first non-internal RFC 1918 IPv4; fails fast if none; `10.0.2.2` for an Android emulator), `PRINTER_PORT`. The printer simulator listens on 0.0.0.0 because the helper refuses loopback (no backdoor). Cases: hello shape, hello with evil origin (403, no CORS), preflight from hub (204, all 5 headers) and from evil (403), POST without Origin, unknown route, print printed/duplicate/parallel duplicate/refuse/paper_out/drop_mid_job (16 KiB), non-private host, invalid body, 500 KiB body (413), printer-status ok/paper_out. `conformance/vitest.config.ts`, `conformance/README.md` (in-process, running PC helper, Android emulator with `adb forward`), script `conformance`, tsconfig includes `conformance`, `.github/workflows/print-helper.yml` (ubuntu, Node 22: test, typecheck, conformance; Task 6 extends it). Simulated printer only. Tests: 18 (same suite is the Task 9 acceptance test); also passes against a separately started `dev` process.
- Print helper Task 9 (Android raw printing, idempotency, conformance on an emulator): `PrintRequests.kt` (request validation mirroring the zod schemas: jobId `[A-Za-z0-9-]` 1..64, host 1..253, integer port 1..65535, strict padded base64 by a character loop, decoded <= 256 KiB, `java.util.Base64`), `RawPrinter.kt` (`queryStatus` DLE EOT 1,2,4 with cover bit 0x04 / paper bits 0x60; `send` with 3 s connect, 1 KiB chunks, 10 s watchdog thread that closes the socket, `shutdownOutput` then read to EOF, success only after the peer closes; refused or connect timeout = `offline` with 0 bytes; a chunk cut off mid-write counts as written), `JobStore.kt` (last 1,000 results in `filesDir/jobs.json`, temp file + `ATOMIC_MOVE`, provisional `uncertain/unknown` record before sending, corrupt file starts empty, concurrent same-jobId requests join one `CompletableFuture`), `PrintApi.kt` (the `PrintHandler`: validate, private-host check, in-flight/stored duplicate, status first, send, map to `printed | failed | uncertain`; logs without bytes), wired in `HelperService` (500 mapped in `HelperServer`). `MainActivity` accepts `--ez autostart true` so CI can start the (non-exported) service. CI: `.github/workflows/print-helper-android.yml` (JDK 17, Android SDK, Gradle 8.9 wrapper, `./gradlew test assembleDebug`, then an API 34 x86_64 emulator job running `ci/run-conformance.sh`: install APK, `adb forward tcp:9123 tcp:9123`, conformance suite with `HELPER_URL`, `PRINTER_HOST_FOR_HELPER=10.0.2.2`, `HELPER_HUB_ORIGIN`). Tests written: RawPrinterTest 10, JobStoreTest 8, PrintRequestsTest 9, PrintApiTest 11 (on a `FakePrinter` ServerSocket: ok, refuse, drop after 64 bytes with RST, never-read, cover/paper). WRITTEN BUT NOT COMPILED OR RUN HERE (no JDK/Gradle/Android SDK); the emulator conformance run has not happened.
- Print helper Task 4 (Print and printer-status endpoints with jobId idempotency): `src/jobs.ts` (`JobStore.load(dataDir, log, {cap})`: in-memory map + `jobs.json`, last 1,000, atomic temp-file + rename with a serialised write chain, in-flight jobs as promises, missing/corrupt file starts empty with a warning), `src/print.ts` (`createPrintHandlers`: in-flight await, stored result, else `queryStatus` (fault -> `failed`), provisional `uncertain/unknown` record persisted before sending so a crash never leads to a second original, `sendRaw` -> `printed` / `failed` (0 bytes) / `uncertain` (bytes > 0); duplicates return the stored result with `duplicate: true`; one log line per print without bytes or text; injectable send/status/timeouts/clock), wired in `src/main.ts`. In-flight is checked before the store so a duplicate arriving during a send gets the final result, not the provisional one. Tests use the printer simulator (simulated only; the 192.168.x test host is redirected to loopback by an injected send/status wrapper) and core's real sales invoice bytes (`test/fixtures.ts`): byte-identical job, `SALES INVOICE` text, drawer op, sequential and concurrent duplicates, refuse, paper_out, drop_mid_job, blackhole (from start: failed/timeout; after a good status: uncertain), restart persistence, provisional record, eviction, corrupt file, non-private host. Tests: 17 added (119 in the package).
- Print helper Task 8 (Android helper app, foreground service and loopback server): NEW `apps/print-helper-android/` Gradle project (AGP 8.5.2, Kotlin 2.0.20, compileSdk/targetSdk 34, minSdk 26, JUnit 5 via `de.mannodermaus.android-junit5`, NanoHTTPD 2.3.1, `org.json:json` for JVM tests; `gradle-wrapper.properties` for Gradle 8.9, wrapper jar not committed, run `gradle wrapper` once). Plain-Kotlin `Origins.kt` (`isHubOrigin`, `isPrivateHost`, ported from the TS contract, no InetAddress), pure `HelperRouter.kt` (origin rules, OPTIONS preflight with all 5 headers, `GET /v1/hello` with `platform: android`, 404, 413 over 400 KiB, optional `PrintHandler` for Task 9; `/v1/print` and `/v1/printer-status` are 404 until then), `HelperServer.kt` (NanoHTTPD adapter bound to 127.0.0.1:9123), `HelperService.kt` (foreground service type specialUse, notification "POS print helper is running", `START_STICKY`, server started once), `MainActivity.kt` (Running/Stopped probe over a raw socket, version, hub domain, Start button). Manifest permissions INTERNET, FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, POST_NOTIFICATIONS, RECEIVE_BOOT_COMPLETED. `BuildConfig.HUB_DOMAIN` from `-PposHubDomain` (default `example.invalid`), version from `-PposHelperVersion` (default 0.1.0). One shared case table: Gradle `copySharedCases` copies `apps/print-helper/contract/cases/*.json` onto the unit-test classpath; `OriginsTest`/`PrivateHostsTest` iterate them. Tests written: OriginsTest 19 + PrivateHostsTest 50 table cases (+2 load checks), HelperServerTest 15 router + 3 on a real NanoHTTPD. WRITTEN BUT NOT COMPILED OR RUN HERE (no JDK/Gradle/Android SDK on this machine).
- Print helper Task 3 (Config, loopback server, CORS and local-network-access preflight): `src/config.ts` (`loadConfig(env, platform, home)`: port 9123, hub domain from build-time `__POS_HUB_DOMAIN__` or `POS_HELPER_HUB_DOMAIN`, placeholder `example.invalid` with a warning, data dir per platform, `POS_HELPER_PORT/DATA_DIR/LOG_LEVEL`), `src/server.ts` (`createServer`, `listen`; 127.0.0.1 only; origin gate before routing: hub origin gets `Access-Control-Allow-Origin` + `Vary`, other origins 403 with no CORS headers, no-Origin only `GET /v1/hello`; preflight 204 with Allow-Methods/Headers, `Access-Control-Allow-Private-Network: true`, Max-Age 600; zod validation, `printer_not_private`, 400 KiB body limit by Content-Length and streaming count answered with 413 then close; 30 s request/header timeouts; missing handlers 404), `src/log.ts` (rotating file log 1 MiB x 3, `memoryLogger`, drops `bytesBase64`/`body`/`bytes`, strings cut at 200), `src/version.ts` (from package.json), `src/cli.ts` entry (`dev` script now `tsx src/cli.ts`), `start()` in `src/main.ts`; tsconfig `resolveJsonModule`. Tests: 19 added (`test/server.test.ts`, 102 total in the package).
- Print helper Task 2 (Helper contract `@pos-base/print-helper/contract`): `contract/index.ts` — `HELPER_PORT` 9123, `HELPER_API_VERSION`, `HELPER_NAME`, `MAX_PRINT_BYTES` (256 KiB), `MAX_BODY_BYTES` (400 KiB), `HelperStatus`, zod schemas + types `HelperHello`, `HelperPrintRequest` (jobId `[A-Za-z0-9-]` max 64, port 1..65535, strict padded base64 with decoded size by length arithmetic, no `Buffer`/`node:`), `HelperPrintResult`, `PrinterStatusRequest/Result`, `HelperError` (invalid_request, printer_not_private, origin_not_allowed, not_found, payload_too_large), `PRINTER_FAULTS` with a compile-time exact-match check against escpos-transport's `PrinterFault`, `isHubOrigin` (anchored, escaped, https only, no port/path), `isPrivateHost` (10/8, 172.16/12, 192.168/16, 169.254/16, `.local`, fe80::/10, fc00::/7; never loopback, localhost, public or other hostnames). Shared case tables `contract/cases/origins.json` and `private-hosts.json` (exported as `./contract/cases/*`) for the Android app (Task 8) to assert identically. Tests: 81 (83 with smoke).
- Print helper Task 1 (Scaffold `apps/print-helper`): `package.json` (version 0.1.0, type module, private, exports ./contract), `tsconfig.json` (extends base, strict), `vitest.config.ts` (node environment, test/**/_.test.ts), `src/main.ts` (stub start() export, auto-runs only if executed directly), `contract/index.ts` (empty public API), `test/smoke.test.ts` (contract resolves, main exports start). Dependencies: zod ^3, @pos-base/escpos-transport workspace:_. Dev dependencies: @pos-base/core workspace:*, @types/node ^22, esbuild, postject 1.0.0-alpha.6, tsx, vitest. Tests: 2 passing, typecheck clean, lint clean.
- Print helper Task 0 (provisional `packages/escpos-transport`, hub H10/H11 interface): built on this branch only because the hub's version is not here yet (the hub is being built in parallel); the hub's version should win on merge if they differ. `src/{types,send,status,index}.ts` — `sendRaw` (connect timeout / refused -> `offline` with bytesWritten 0 = safe to retry; ok only after the peer closes cleanly after our FIN; write timeout -> `timeout` with bytesWritten from the kernel, so a blackholed printer never counts as sent) and `queryStatus` (`DLE EOT 1,2,4`; cover bit 0x04 of n=2, paper bits 0x60 of n=4). `test-support/` — `startPrinterSim` (modes ok, paper_out, cover_open, refuse via real ECONNREFUSED, blackhole, drop_mid_job RST after 64 bytes, slow 32 B/50 ms; status queries answered and not recorded as jobs) and `decodeEscPos`; `pnpm printer-sim` runs the simulator standalone. Over TCP the sender only knows bytes handed to the kernel, so drop_mid_job asserts bytesWritten > 0 (the sim sees exactly 64). Simulated only, no real printer. Tests: 17.

## 2026-12-07 — cloud

- Graph: `graphify update .` after the cloud build.
- Cloud Task 26 (CI): `.github/workflows/cloud.yml` — job `local-db` (Postgres 16 service: `db:test` with and without the seed, function/back-office/cloud-contract tests, typechecks, back-office build, regenerated `database.types.ts` and fixtures must equal the committed ones, `sync-pin --check` so PIN code drift between core and the Edge Function fails CI, lint), job `supabase` (`supabase start` + `supabase test db` with real pgTAP/auth/storage — the check that could not run on the build machine), job `deno-check` (`deno check` on every Edge Function entry). Not pushed, so the workflow has not run yet.
- Cloud Task 16 (Demo seed): `supabase/seed.sql` — platform admin `admin@pos-base.local`, demo supplier record, _Kusina Demo Inc._ (TIN 000123456, VAT) created through `create_business` as the admin, owner `owner@demo.local` (both `demo-password`; auth users get `auth.identities` rows only when that table exists, so the seed also loads on the local stub), store Makati (00001, 05:00), printer 192.168.1.50:9100, tills DEMO-MIN-0001/2, Dine In service charge 10 %, 4 departments, 20 Filipino PLUs priced at levels 1 and 2, staff 1001/2001/3001 with core's frozen PIN hashes (2580/1470/3690, checked against `packages/core/src/testing` and `verifyPin`). Five pgTAP files assumed an empty database (`supabase test db` runs after the seed), so their platform-admin counts are now scoped to the test's own businesses and their `platform_settings` inserts upsert. `db:test --seed`: 573 pass. `supabase db reset` itself was not run (no Docker).
- Cloud Task 11 (RLS coverage and cross-tenant matrix): `900_rls_coverage` (every public table has RLS and a policy, or is on a commented deny-all list — `till_pairing_codes`, `hub_claim_attempts`, `hub_release_channels` — with no anon/authenticated privileges; every view `security_invoker`; every definer function has a fixed `search_path`; anon can execute only six read-only `app.*` helpers; both hub buckets private) and `910_cross_tenant_matrix` (two fully populated businesses; as user A and as hub A1 every table and view shows 0 rows of business B, hub A1 sees 0 rows of store A2; insert/update/delete/move attempts into B all refused; B's row counts unchanged; positive controls). Gap found and fixed in `20261205001300_rls_fixes.sql`: `app.touch_updated_at()` was still executable by PUBLIC. Tests: 10 + 203.
- Cloud Task 23 (Stores, printers & tills with pairing and hub panel): `/stores` list and StoreForm (branch code, business-day cut-off default 05:00 saved as `HH:MM` with the helper text, footer lines), PrinterForm (IP/host, port 9100, width 48 or 42 only), TillForm (MIN, machine serial, PTU, PTU date, serial width ≥ 6, receipt printer of the same store; `till_registration_locked` explained), PairDeviceDialog (`issue_till_pairing_code`, code shown once with expiry and the hub address, cleared on close; "Code active until …" from `till_pairing_status`), HubPanel (Set up / Replace hub via `hub-credential issue-claim-code` showing `pos-hub pair` or `pos-hub restore`, Revoke behind a typed confirmation; address, LAN IP, last seen). Last placeholder page removed. Tests: 117 back office in total.
- Cloud Task 18 (invite-owner): migration `20261205001200_invite_owner.sql` — `invite_owner_check` (platform admins only, caller JWT), service-role-only `auth_user_id_by_email` and `add_business_owner` (idempotent owner membership). Edge Function `invite-owner`: new email → `auth.admin.inviteUserByEmail` (redirect `<BACKOFFICE_URL>/accept-invite`) → `invited`; existing user → magic link (`signInWithOtp`, no user creation) → `already_registered`; then the owner membership. The only path that creates an owner; works with sign-up disabled. GoTrue/Deno not executed here (faked in Vitest). `database.types.ts` regenerated. Tests: `097_invite_owner.test.sql` (11), function tests 78 in total.
- Cloud Task 13 (Hub address and ACME DNS challenge): migration `20261205001050_hub_address.sql` — `hub_self()` and `hub_record_lan_ip(ip)` (live hub only; RFC 1918 IPv4 only). `_shared/dns.ts`: `DnsProvider` with a Cloudflare implementation (round 5; A records TTL 300 unproxied, TXT TTL 60; env `DNS_API_TOKEN`, `DNS_ZONE_ID`) and an in-memory fake. Edge Function `hub-address` (`set-lan-ip`, `set-acme-txt`, `clear-acme-txt`): the request carries no hostname at all — any extra key is refused — and every record name comes from the caller's own `hubs` row. The hub domain is still a placeholder (`pos-base.invalid`) until the user supplies it. Cloudflare and Deno were not called for real (fake fetch in tests). Tests: `092_hub_address.test.sql` (11), function tests 70 in total.
- Cloud Task 14 (Hub releases and snapshot storage): migration `20261205001100_hub_releases.sql` — `hub_release_channels` (service role only; sha256 checked), `hub_latest_release(p_channel)` (live hubs only; channel defaults to the hub's `release_channel`, so staged rollout = moving a store to `pilot`; returns version, path, sha256, signature and `minHelperVersion`), private buckets `hub-releases` (hubs read) and `hub-snapshots` (a hub writes and reads only under its own store id folder, platform admins read, nobody updates or deletes). Tests: `095_hub_releases.test.sql` (21).
- Cloud Task 25 (Daily sales and Z-reading history): `/sales` By day (store and date filter, last 14 days in Asia/Manila; per day gross, VATable, VAT, VAT-exempt, zero-rated, SC, PWD, service charge, voids, refunds, net in `₱1,250.00` form via core `formatPesos`; "Z reading missing for N till(s)"; training events shown as a count, never summed; GT continuity badge) and `/sales/z` (Z counter, reset counter, invoice range, net, old → new GT, continuity warning, `journal_gaps` list) with a BIR journal export per till and date range: CSV one row per event in seq order and the core `renderJournalText` electronic journal ending `CHAIN OK` / `CHAIN BROKEN AT <seq>` (events rebuilt with exactly core's keys so hashes verify). Tests: 100 back office in total.
- Cloud Task 12 (Hubs and hub-credential): migration `20261205001000_hubs.sql` — `hubs` (one per store, hostname `h-<8 base32>.hub.<domain>`, claim code hash hidden by column grants, `revoked_at`), append-only `hub_credentials_log`, `hub_claim_attempts`; RPCs `hub_issue_claim_code` (owner/admin or platform admin), `hub_claim` and `hub_set_auth_user` (service role only; single-use code, 10 failures per IP per 10 min → rate limited), `hub_revoke`. `app.hub_id/hub_store_id/hub_business_id` now also require a live `hubs` row whose `auth_user_id` is the caller, so a replaced or revoked hub is refused (`not_a_hub`) at its very next call even before its access token expires (Review Focus 5) — supabase-js's `auth.admin.signOut` needs the user's own token, so replacement deletes the old hub auth user (sessions and refresh tokens gone) and creates a new one. Edge Function `hub-credential` (`issue-claim-code` / `claim` without JWT / `revoke`; `_shared/supabase-admin.ts`; `verify_jwt = false` in `config.toml`; `HUB_DOMAIN` placeholder `pos-base.invalid`). `tests.as_hub` now also upserts a matching hubs row. GoTrue/Deno not available here: the auth admin calls are faked in Vitest, the database side is real. `database.types.ts` regenerated. Tests: `090_hubs.test.sql` (46), function tests 51 in total.
- Cloud Task 15 (`@pos-base/cloud-contract`): re-exports core `StoreMasterData`/`JournalEvent`/`ZReading` and defines only payloads — `MasterDataResponse`, `PushResult`, `MAX_PUSH_BATCH` = 500, `HubCredentials` and strict zod schemas (`MasterDataResponseSchema` wraps core `validateStoreMasterData`). A real-database integration test (throwaway `pos_base_test_*` DB) seeds a business, calls `hub_masterdata` as a hub and writes `fixtures/store-master.json` (passes core's validator), and pushes core-sealed events (KNOWN_EVENT's payload re-sealed with real UUIDs) through `hub_push_events` / `hub_fetch_events`: the fetched events pass `validateEvent` and `verifyChain` after the jsonb round trip (`fixtures/journal-roundtrip.json`). `supabase gen types` needs Docker, so `gen:db` runs `scripts/gen-db-types.mjs` (introspects a throwaway DB into supabase-js's `Database` shape). Fixtures are excluded from prettier. Tests: 12.
- Cloud Task 24 (Staff & PINs screen): `/staff` list from `staff_public` (role, stores or "All stores", active, "PIN set"/"No PIN"), StaffForm (employee no., name, role, store checkboxes with "All stores" = empty list, active; duplicate employee no. message), SetPinDialog (masked entry twice, 4–6 digits, `set-staff-pin` function; `pin_invalid`/`pin_weak`/`forbidden` mapped to plain messages; the browser never hashes or stores a PIN). Tests: 88 back office in total.
- Cloud Task 10 (Z-reading history, daily sales, gaps): migration `20261205000900_readings.sql` — append-only `z_readings` projection (columns 1:1 with core `ZReading` + `ReadingTotals`) filled by a trigger on live `reading.z` events; `continuity_ok` false when old GT ≠ previous Z's new GT (unless the reset counter went up) or new ≠ old + gross — stored as a warning, never rejecting the event; malformed readings and duplicate Zs never block the journal; `daily_sales` view (per store/day sums, till and Z counts, continuity warnings, training events counted separately) and `journal_gaps` view (missing seq ranges). Tests: `080_readings.test.sql` (22).
- Cloud Task 22 (Menu & prices screens): `/menu` section ("One menu and price list for all your stores") — PluList (search, new item), PluEditor (10-level price grid labelled with the categories on each level; pesos via core `parsePesos`, `150` → 15000; cleared levels delete their price row), Departments, SalesCategories (price level, tax-class override, service charge % → basis points, max 20 %, helper text on the VAT-exclusive base), TendersAndReasons, ImportPlus (CSV preview with per-row errors, import disabled while errors exist, `import_plus` → "12 added, 3 updated", template download). Tests: 76 back office in total.
- Cloud Task 9 (Append-only journal and hub sync RPCs): migration `20261205000800_journal.sql` — `journal_events` (core envelope columns, `cloud_seq`, unique `(till_id, seq)`, `document_no` from the payload; extra `occurred_at_raw` keeps the till's exact `occurredAt` string so the hash re-verifies after the round trip, and ids must be canonical lowercase UUIDs); update/delete/truncate revoked from every API role and blocked by triggers even for the owner (`journal_append_only`); `app.till_has_events` now real, so MIN/serial edits lock (`till_registration_locked`); `hub_push_events` (per-event `accepted`/`duplicate`/`conflict`/`rejected` with `chain_break`/`wrong_store`/`unknown_till`/`invalid`, ≤ 500), `hub_fetch_events` (paged original envelopes), `hub_till_cursors` (contiguous seq per till). Tests: `070_journal.test.sql` (46), MIN-lock case in `020` (20).
- Cloud Task 8 (Master data version and hub_masterdata): migration `20261205000700_masterdata.sql` — statement-level triggers (transition tables) on every master-data table bump `businesses.masterdata_version` for the affected businesses (a `platform_settings` write bumps all; `businesses` itself bumps via a row trigger only when a non-version column changes); `hub_masterdata(p_known_version)` returns `{unchanged, version}` or core `StoreMasterData` (camelCase, store-scoped tills/printers/unexpired pairing codes, 4-key tax settings, 10-slot price arrays, staff allowed at the store with `pinHash`); `not_a_hub` for non-hubs, `supplier_not_configured`. Tests: `060_masterdata.test.sql` (35).
- Cloud Task 19 (Platform admin screens): `/admin` routes inside `RequirePlatformAdmin` (non-admins get 404) — Businesses (owner invited or not, store count, "n of m stores have a hub"), CreateBusiness (`create_business` with a 9-digit TIN, then on to the invite), InviteOwner (`invite-owner`, "Invitation sent to …"), SupplierSettings (single `platform_settings` row via upsert, printed on every receipt). Tests: 59 back office in total.
- Cloud Task 7 (Till pairing codes): migration `20261205000600_pairing.sql` — `till_pairing_codes` (one per till, hash only, no API access), `app.pairing_code_hash` (same normalisation and SHA-256 as core `pairingCodeHash`; pinned vector for `abcde-fgh1o`), `issue_till_pairing_code(p_till)` (owner/admin or platform admin; 10 Crockford characters from `gen_random_bytes`, `XXXXX-XXXXX`, 24 h, replaces the previous code; refuses inactive tills), `till_pairing_status` view (security invoker over a definer function; expiry only). Tests: `055_pairing.test.sql` (16).
- Cloud Task 6 (Staff and PBKDF2 PINs): migration `20261205000500_staff.sql` — `staff` (employee no., role cashier/supervisor/manager, `pin_hash` must match `pbkdf2-sha256$…`, `store_ids` empty = all stores, checked against the business); API roles get column grants without `pin_hash`; `staff_public` (security invoker, `has_pin` via `app.staff_has_pin`); `can_set_staff_pin` (caller-JWT authorization) and service-role-only `set_staff_pin_hash`. Edge Function `set-staff-pin` as `handler.ts` (`createHandler(deps)`, Web APIs only) + Deno entry `index.ts`; rules `pin_invalid` / `pin_weak` in `pin-rules.ts`. `_shared/pin.ts` is a byte-identical copy of core `pin.ts` made by `scripts/sync-pin.ts` (`--check`; root script `sync-pin`). New workspace package `@pos-base/supabase` (Vitest for function handlers; Deno is not installed here, so the Deno entry is typechecked only, never run). Tests: `050_staff.test.sql` (27), function tests 35 (incl. `KNOWN_PIN_HASH` and core `verifyPin`).
- Cloud Task 20 (App shell, business picker, Business & BIR setup): `AppShell` (left nav Business / Stores & tills / Menu & prices / Staff & PINs / Daily sales, Admin for platform admins, business picker, sign out), `useCurrentBusiness()` (localStorage with try/catch), `NoBusiness` (no self-serve creation), `BusinessSetup` (TIN `000-000-000` saved as 9 digits; VAT-registered change behind a confirm dialog), `TaxSettings` (percent ↔ basis points with integer maths, truncate default with the consultant helper text, no service-charge field), `validators.ts` (`tinSchema`, `branchCodeSchema`), accessible `ConfirmDialog`. Tests: 47 back office in total.
- Cloud Task 5 (Catalog): migration `20261205000400_catalog.sql` — `departments`, `plus` (code format, tax class `vatable`/`vat-exempt`/`zero-rated`, SC/PWD eligible, open price), `plu_prices` (levels 1–10, bigint centavos ≥ 0; a missing level = not sold there; owners may delete a level), no `store_id` anywhere (one menu per business); business-consistency triggers; `import_plus(p_business, p_rows)` (security invoker; core camelCase rows; upsert by code, replaces price rows, `{inserted, updated}`; `import_row_invalid:<index>:<reason>` rolls back the whole call; `not_authorized`, `batch_too_large` over 5000). Tests: `040_catalog.test.sql` (48).
- Cloud Task 21 (CSV import parser): `apps/backoffice/src/features/plu-import/parsePluCsv.ts` (papaparse; header any order/case; prices through core `parsePesos` — `120.5`→12050, `1,250.00`→125000, `₱99`→9900, `-5`/`12.345` rejected with line numbers; booleans y/yes/true/1 and n/no/false/0/blank; tax class V/E/Z and underscore spellings normalised to core values; duplicate code (case-insensitive) on the second line; unknown department; BOM and CRLF; any error → no rows), `PluImportRow` (core camelCase, 10 prices) and `template.csv`. Tests: 14.
- Cloud Task 4 (Settings and create_business): migration `20261205000300_settings.sql` — `tax_settings` (PH defaults 1200/2000/2000, rounding `truncate`, version bumped on update, API roles may update only the four settings), `sales_categories` (price level 1–10, tax-class override, `service_charge_bp` 0–2000), `tender_types`, `void_reasons` (unique per business+kind+code — deviation from the plan's per-business code so the four reasons exist for each kind), single-row `platform_settings` (supplier/accreditation, platform admins write); `create_business(p jsonb)` (camelCase `BusinessProfile` keys; `not_platform_admin` otherwise) seeds tax settings (VAT 0 for non-VAT), Dine In/Take Out, CASH/CARD/GCASH and 12 void reasons, no membership. Tests: `030_settings.test.sql` (31).
- Cloud Task 17 (Back office scaffold, sign-in, accept invite): `apps/backoffice` (Vite + React 18 + react-router 6 + react-query 5 + supabase-js 2, port 5174) with `SupabaseProvider` (injectable client), `AuthProvider`/`useSession`/`useWhoami` (zod-checked `app_whoami`)/`RequireAuth`/`RequirePlatformAdmin` (404 for non-admins), `SignIn` (no sign-up link; wrong password → "Email or password is incorrect"; forgot password), `AcceptInvite` (password twice → `updateUser`), Daylight components Button/Field/Table/PageHeader/Toast. `packages/daylight` is a PLACEHOLDER with the agreed `--dl-*` tokens and @fontsource fonts because till Task 3 (its owner) is on another branch — at merge keep the till version. Root eslint ignores `**/dist`. Tests: 12.
- Cloud Task 3 (Stores, printers and tills): migration `20261205000200_stores_tills.sql` — `stores` (branch code, `business_day_cutoff` default 05:00, footer lines), `printers` (IP/host, port, width 42/48), `tills` (MIN unique per business, machine serial, PTU, serial width ≥ 6, receipt printer); consistency triggers `store_business_mismatch` / `printer_store_mismatch`; `tills_lock_bir_fields` raises `till_registration_locked` once `app.till_has_events` (stub false until Task 9); RLS select for members, insert/update for owners/admins and platform admins, no deletes. Tests: `020_stores_tills.test.sql` (18).
- Cloud Task 2 (Tenancy): migration `20261205000100_tenancy.sql` — `businesses` (TIN 9 digits, branch code 3–5 digits, `masterdata_version`), `memberships` (owner/admin), `platform_admins` (service role only); RLS on all three; insert/delete/truncate revoked from API roles and owners may update only the BIR columns; `app` helpers `is_platform_admin`, `my_business_ids`, `has_role`, `hub_id`/`hub_store_id`/`hub_business_id` (security definer, empty search_path), `app.touch_updated_at()`; `public.app_whoami()`. Tests: `010_tenancy.test.sql` (25).
- Cloud Task 1 (Supabase scaffold and pgTAP helpers): `supabase/config.toml` (`supabase init`; sign-up disabled for `[auth]` and `[auth.email]` — onboarding by our team, round 3; `site_url` `http://localhost:5174`, redirect `/accept-invite`; email confirmations off locally). `supabase/tests/000_helpers.test.sql` defines `tests.create_user`, `tests.as_user`, `tests.as_hub`, `tests.as_anon`, `tests.as_service`, `tests.as_owner`. No Docker on the build machine, so `scripts/db-test/` adds a local stand-in for `supabase test db`: it creates a throwaway `pos_base_test_*` database on the local PostgreSQL, loads a minimal Supabase stub (`supabase-stub.sql`: roles `anon`/`authenticated`/`service_role`, `auth.users`, `auth.uid()`/`auth.jwt()`/`auth.role()`, default grants in `public`, `pgcrypto` in `extensions`, `storage.buckets`/`objects`/`foldername`), real pgTAP when installed or a pgTAP-compatible subset (`pgtap-shim.sql`), every migration, runs `supabase/tests/*.test.sql` and drops the database. Root scripts: `db:start`, `db:reset`, `db:test` (local runner), `db:test:supabase` (`supabase test db`).

## 2026-12-07 — till

- Till Task 24 (Accessibility pass): `e2e/a11y.spec.ts` (6 tests) runs axe (wcag2a/2aa/21a/21aa/22aa) on 26 real states — pairing, device check, login, shift open/close, sales (empty, search open, with items), void-line, supervisor, training banner, payment, SC/PWD (whole bill and per head), sale complete, transactions list/detail, void-sale reason, refund, readings before/after X, keys help, open price — zero violations; checks every interactive element ≥ 48×48 px (keypad keys ≥ 64; radio/checkbox measured by their label card), dialog `aria-modal` + accessible name = visible title, `aria-live=polite` amount due on sales and payment that changes after adding an item and applying SC/PWD, the 2px/2px focus ring, and a keyboard-only flow (no click/tap) from pairing to an X reading via SC/PWD and cash. Fixes: keypad/button minimum widths, focusable scrollable `ReceiptPreview`, `aria-live` on the payment amount due, shift open/close keypads focus on mount. The outbox backoff unit test waits on conditions instead of a fixed 30 ms sleep (was flaky under load). Totals: till unit 289 tests / 39 files, e2e 36 (two clean runs), typecheck and lint clean; core 286 unchanged.
- Till Task 21 (Reprint): `src/sale/reprint.ts` `reprint(sourceEventId, deps)` — any logged-in user; sale invoices, void/refund slips and X/Z readings (anything else refused, nothing written); prints core's REPRINT copy via `printEvent(source, { reprint: true, kickDrawer: false })`, never opens the drawer, never consumes a serial, and journals exactly one `document.reprinted { sourceEventId, documentNo }` (documentNo from the printer's `documentNoOf`: invoice/slip number, `X-n`, `Z-n`) — if the printer's own "didn't print → No" path already logged one, it isn't duplicated. Transactions: "Reprint" on the sale detail and on slip and reading rows, then a REPRINT `ReceiptPreview`. `reprint.issued` appears nowhere in the code (static test). Known limits: the event is journaled after the print attempt completes; a refund slip for another till's invoice has no local original to render. Tests: `test/screens/reprint.test.tsx` (8: serials unchanged, one event, REPRINT in text, slips, Z reprint shows the same grand totals, X), `e2e/reprint.spec.ts`.
- Till Task 22 (Training mode): `src/training/training.ts` `startTraining` / `endTraining` (supervisor PIN, empty bill only — "Finish or clear the current bill first"; journal `training.started` / `training.ended { supervisorId }`; resolves false on cancel). While on, every event is sealed `training: true`, sales/voids/refunds take `T-` numbers from core's training series, receipts carry core's "TRAINING — NOT A SALES INVOICE" banner top and bottom (printed with an ASCII hyphen by core's PC437 mapping), the drawer is never kicked (checked in sale, void and refund paths), X/Z are disabled and core skips the Z gate; the mode survives reload. `TrainingBanner` (amber `--dl-warning` on `--dl-warning-bg`, `role=status`, "TRAINING MODE — nothing here is a real sale") on the login screen and every signed-in screen; the bill and payment panel turn amber and the label reads "Training total". "Start training" / "End training" in the sales header when the bill is empty. Tests: `test/training/training.test.ts` (6: supervisor required, live #1 → T-000001, T-000002 → next live 0000000002, receipt banner twice, no drawer block, X excludes training, reload keeps training), `e2e/training.spec.ts`.
- Till Task 18 (Refund): `src/sale/refund.ts` `refund(invoiceId, lines, reasonId, payments, deps)` — validated before the supervisor PIN (active `refund` reason, quantities ≤ what remains → "Can't refund more than was sold (N left)", voided invoices refused), amount only from core `computeRefund` (SC/PWD and service-charge reversal), recomputed inside the append against the working state, journals `refund.issued` on the till's own `refund` series (`T-` in training), prints the REFUND SLIP (drawer for cash, never in training); allowed after Z. Another till's invoice: hub lookup when online (already-refunded quantities counted from the hub's adjustments), "Only this till's invoices are available offline" otherwise; the printer gains an additive `originalInvoice` option so that slip can print. One refund payment of core's `refunded.totalDue` per refund in R1. `RefundScreen` (line steppers, reason, refund tender + reference, live core preview, "Refund ₱X") from Transactions; list shows "Refunded N". Tests: `test/sale/refund.test.ts` (10: full SC refund 71428, repeat refused, partial then rest, slips 1 and 2 independent of other series, offline other-till message, supervisor cancel, card no drawer, training), `e2e/refund.spec.ts`.
- Till Task 23 (PWA install, offline shell, safe updates, supported devices): `vite-plugin-pwa` with `registerType: 'prompt'`, app shell and self-hosted fonts precached, `navigateFallback` with `/v1/*` denied and never cached; manifest "pos-base till" standalone, theme `#11705a`, background `#fbfaf7`, icons (SVG + generated 192/512/maskable PNGs via `scripts/make-icons.mjs`, zlib only). `src/pwa/update.ts` registers `/sw.js` directly (no `workbox-window` dependency) and applies a waiting update only between sales (no live bill lines, no dialog open) with an "Update ready — applies after this sale" notice. `src/pwa/device.ts` `isSupportedTill(ua, maxTouchPoints)`: Chrome/Edge/Chromium on Windows, Linux and Android only; iPhone/iPad (incl. iPadOS desktop UA), Safari, Firefox, macOS and ChromeOS get `UnsupportedDeviceScreen` "This device can't be used as a till. Use a PC or an Android tablet." (automation's `HeadlessChrome` counts as supported). Fake hub gains `setStaticOffline`. Tests: `test/pwa/device.test.ts` (14), `test/pwa/update.test.ts` (1), `e2e/offline-shell.spec.ts` (reload with hub and static files down comes from the service worker; login, cash sale, printed through the fake helper; iPad UA refused).
- Till Task 20 (Z reading): `runZReading(businessDate, deps)` / `runZReadingFull` refuse training mode, an open shift ("Close the open shift first") and a second Z for the same business day, require a supervisor PIN (cancel writes nothing), compute the reading with core `computeZReading`, journal `reading.z` (forwarded by the outbox like any event, even when standalone) and print it; a print failure never undoes the Z. `dayToClose` = the open business day, else today's. Readings screen Z card: "Close business day {date}", danger "Run Z reading" with a "can't be undone" confirm, then supervisor, then a read-only summary with Z counter, reset counter, old and new grand total (nothing edits the grand total). `SignedIn` shows "Readings" in the header when no shift is open so the Z is reachable after the last shift closes. After the Z the selling gate opens the next day. Tests: `test/readings/z.test.ts` (7: carried Z counter 4 → 5, reset counter carried, grand totals equal core, printed "Z Counter" and "Reset Counter", refusals, standalone outbox row, gate before/after), `e2e/readings.spec.ts` next-day sale blocked until Z then allowed (Playwright `page.clock`).
- Till Task 17 (Transactions lookup and post-payment void): `TransactionsScreen` (F2) lists this till's documents for the business day from the local journal, newest first (sales with Voided / Refunded tags, void and refund slips, readings), search by document no. (full or numeric suffix), sale detail; another till's invoice via `GET /v1/invoices` when online (read-only), offline "Only this till's invoices are available offline". `src/sale/voidSale.ts` `voidSale(invoiceId, reasonId, deps)`: active `invoice-void` reason required, pre-checked with core `voidInvoice` before asking `requireSupervisor` (ALREADY_VOIDED, VOID_AFTER_Z "use refund instead", TRAINING_ONLY / NOT_IN_TRAINING mapped to friendly messages), journals `invoice.voided` with the slip number from the till's own `void` series (`training` in training mode) — invoice numbers untouched — then prints the VOID SLIP in the background, kicking the drawer when a drawer-opening tender is handed back outside training (flagged for the BIR consultant). Tests: `test/sale/voidSale.test.ts` (6: slips 1 then 2 with invoice serial unchanged, second void refused, void after Z refused, supervisor cancel writes nothing), `test/screens/TransactionsScreen.test.tsx` (3), `e2e/void-sale.spec.ts`.
- Till Task 19 (X reading): `src/readings/readings.ts` `runXReading(scope, deps)` / `runXReadingFull` run core `computeXReading` over the whole journal (core windows from the last Z, or to one shift) with `readingNo = xCounter + 1`, journal `reading.x` and print it (no drawer; a print failure never undoes the reading); no reset; refused in training mode ("Not available in training mode"). `ReadingsScreen` (F10, or "Run Z reading" from the sales gate): X card with "Whole day so far" / "This shift" scope and "Print X reading", a Z card shell for Task 20, and an on-screen `ReadingSummary` (every figure a core field) plus `ReceiptPreview` of the printed report. Core's `byTender[].name` carries the tender id, so the summary maps ids to master-data names (core quirk, noted for the core owner). Tests: `test/readings/x.test.ts` (6: equals core after 2 sales + 1 void, reading numbers 1 and 2 with identical totals, shift scope, training excluded, training refused, print failure), `e2e/readings.spec.ts`.
- Till Task 14 (SC/PWD flow): `ScPwdDialog` from the payment screen's "SC/PWD" key — coverage "Whole bill (solo diner)" (one holder) or "Share of group" with diners (1..diners holders, SC and PWD mixed), each holder SC/PWD, ID no., name, TIN optional; preview shows core `quoteCart` before/after for SC discount, PWD discount, VAT removed, service charge, VAT on service charge and amount due (no number the core didn't compute; a `CoreError` shows "Check the holder details"). Confirm applies it to the cart (diners written back to the cart) and clears unsaved payments; "Remove SC/PWD" allowed until payment. Button reads "SC/PWD ✓ 1 SC" when applied. Design fix from the orchestrator's review: the unprinted-invoice banner (`payment.css` `.unprinted`) drops its 4px left accent stripe for a calm full-width alert — `--dl-danger-soft` background, `--dl-danger` text (≈5.6:1, AA), small circled "!" icon, 1px bottom border (Daylight has no dark-mode tokens yet). Tests: `test/screens/ScPwdDialog.test.tsx` (6: ₱1,000.00 whole-bill SC → ₱714.28; group 4 diners/1 SC equals core; confirm disabled with empty ID/name; holders capped at diners), `e2e/sc-pwd.spec.ts` (printed receipt text contains holder name, ID no. and signature line).
- Till Task 13 (Payment screen and sale completion): `src/sale/completeSale.ts` `completeSale(payments, deps)` refuses (nothing written) when the selling gate is closed, a reference is missing, core `settlePayments` leaves an amount remaining or core rejects a non-cash overpay; otherwise ONE `appendEvents` writes `sale.completed` with core `buildInvoice` (serial from the `invoice` or `training` series; invoice `issuedAt`/`businessDate` equal the envelope's via an additive extension of the journal's payload-builder context), then clears the draft, then prints in the background with a drawer kick for drawer-opening tenders outside training — a print failure never rolls back the sale. `PaymentScreen`: huge amount due, one button per active tender, cash quick amounts from core `suggestCash`, keypad entry, required references for card/e-wallet, split tenders, BIR breakdown always visible, large change and "New sale" (Enter). `src/sale/unprinted.ts` + `UnprintedBanner`: "Invoice N saved — not printed. Print now" for any sale without a `printed` result (original, or REPRINT after an uncertain print) — Review Focus 1. DINE IN ADOBO×2 + RICE×2 is ₱659.99 under round 5 (plan's ₱653.57 is pre-round-5). Tests: `test/sale/completeSale.test.ts` (9, incl. crash-before-print: serial unchanged, banner listed), `test/screens/PaymentScreen.test.tsx` (4); e2e `sale-cash.spec.ts` (one hub job with drawer kick), `sale-card.spec.ts` (no drawer), `standalone-merge.spec.ts` and `print-hub-down.spec.ts` enabled; shared `e2e/fixtures/flows.ts`.
- Till Task 16 (Line void before payment): `src/sale/voidLine.ts` `voidCartLine({ lineId, reasonId, reasonText?, actorId })` captures core's `InvoiceLine`, asks `requireSupervisor` only when core `canVoidLine` says so (line sent to the kitchen — never set in R1, tested with a fixture), journals `line.voided { cartId, line, reasonId, reasonText?, supervisorId? }` FIRST so abandoned bills are still monitored, then marks the cart line voided (a failed append leaves the line live). `VoidLineDialog`: reason required (active `line-void` reasons + "Other" with text), danger "Confirm void". SalesScreen gains a "Void line" button for the selected line (Delete still works). ESLint now ignores Playwright `test-results/` and `playwright-report/`. Tests: `test/sale/voidLine.test.ts` (5), `test/screens/VoidLineDialog.test.tsx` (4), `e2e/void-line.spec.ts`.
- Till Task 15 (Printing service — hub, then print helper, then queue): `src/print/printer.ts` `printEvent(event, { reprint?, kickDrawer?, actorId? })` renders core `printDocFor` and sends it to the hub print queue (poll 500 ms up to 30 s; printer faults shown as "Printer out of paper" etc.; hub `uncertain` → supervisor chooses Reprint or Mark done, PIN forwarded via additive `requireSupervisorWithPin`; a job still held after 30 s is recorded `uncertain`, so any later "Print now" is a REPRINT, never a second original). Hub unreachable → print helper at 127.0.0.1:9123 with core `renderBytes` (same bytes the hub would send): `failed` → queued, `uncertain` → never auto-retried, cashier asked "Did invoice N print?", "No" records `document.reprinted` and prints a REPRINT (Review Focus 5). Neither → `printQueue` with an on-screen `ReceiptPreview`, flushed through the hub as originals without a late drawer kick. `print.result` recorded for every outcome except queued. `src/print/helperClient.ts` (`probe()` → present/absent/blocked/outdated vs the hub's `minHelperVersion`, probed at boot, on going standalone and every 60 s), `PrintPromptHost`, `usePrintPath()` drives the status bar ("Printing via hub / print helper / No printer — receipts queued"). Real `DeviceCheckScreen` (hub, persistent storage, helper, "Test print through helper"). Manager wiring: `startPrinting()` at boot, `PrintPromptHost` in the shell, shift-close X reading printed. E2E fake print helper `e2e/fixtures/fakeHelper.ts` (contract-validated, CORS + private-network preflight, modes ok/failed/uncertain/absent). Tests: `test/print/*` (22), `e2e/device-check.spec.ts` (3); `e2e/print-hub-down.spec.ts` enabled with Task 13.
- Till Task 12 (Sales screen — search + keypad first): `src/screens/SalesScreen.tsx` + `sales.css`. Autofocused combobox search (PLU code prefix or name substring, max 8, prices from core `resolveLinePrice` — added to `src/core.ts`), keypad and `3*` quantity entry, open-price prompt (keypad + core `parsePesos`), bill with sales-category switch and diners stepper, totals straight from core `quoteCart` (VATable / VAT-exempt / zero-rated / VAT always; SC, PWD, service charge and VAT on service charge when non-zero), amount due `aria-live=polite`, full-width Pay. Keys: ↑/↓/Enter, `+`/`-`, Delete (line void, wired in Task 16), F9 Pay, F2 Transactions, F10 Readings, Esc, `?` help dialog. Below 1024 px the bill is a bottom sheet. Selling gate: Z pending → message + "Run Z reading"; clock behind → supervisor-visible message, no selling. New `SignedIn` shell routes shift open → sales → pay / transactions / readings placeholders, "Close shift" in the header when the bill is empty; open draft restored on reload. `e2e/shift.spec.ts` enabled. Tests: `test/screens/SalesScreen.test.tsx` (13), `e2e/sale-keyboard.spec.ts` (keyboard-only bill + axe).
- Till Task 9 (PIN login and supervisor prompt): `src/auth/pin.ts` (`checkPin` wraps core `verifyPin` only; null hash → "No PIN set — ask a manager"; bcrypt-style hashes fail closed), `src/auth/session.ts` (users from the cached master data so login works with the hub down; 5 wrong PINs lock that user for 60 s, in memory; auto-logout after 10 min idle), `src/auth/supervisor.ts` + `SupervisorPrompt.tsx` (`requireSupervisor(reason)` → `{supervisorId}` or `null`; lists only supervisors/managers and re-checks the role; `SupervisorHost` rendered once in the shell). `LoginScreen`: name tiles then a PinPad that takes physical digits ("Wrong PIN — N tries left", lock countdown). Shell header shows the user and "Log out". PIN length is fixed at 4 in R1 (PinPad auto-submits). `bcryptjs` absent from the lockfile. Tests: `test/auth/*`, `e2e/login.spec.ts` (keyboard PIN + Enter → Open shift; wrong PIN alert).
- Till Task 10 (Shift open/close and business-day gate): `src/shift/shift.ts` (`openShift(float, actorId)` → `shift.opened`, refuses when a shift is open; `closeShift(declared, actorId)` writes `shift.closed` and the shift `reading.x` in one atomic append, expected cash from core `computeShiftCash`, variance via core `sub`, X skipped in training, optional print hook). `src/shift/businessDay.ts` `sellingGate(now)`: clock-backwards guard (more than 2 min before the last journal entry blocks selling, also in training — Review Focus 3), then core `businessDateFor` with the store's fixed cut-off and `assertCanSell` (`Z_REQUIRED` → `z-pending`). `journal.lastOccurredAt()` added. `ShiftOpenScreen` / `ShiftCloseScreen` (keypad entry via core `parsePesos`, blind count then Expected / Declared / Balanced-Over-Short). Tests: `test/shift/*` (20); `e2e/shift.spec.ts` (fixme until wired into the app).
- Till Task 11 (Cart store): `src/sale/cartStore.ts` (`createCartStore`, `cartStore()`, `useCart(): CartView | null` — null without master data). Cart types are core's `Cart`/`CartLine`; `quote` is always core `quoteCart(cart, master, scPwd)` and a `CoreError` rejects a change with state untouched. Each ring-up is its own line; voids set `voided: true` and stay in the cart; qty and diners must be integers ≥ 1 ("use void" for 0). An open cart keeps the master snapshot it started with until cleared; the single open draft is persisted to `drafts` and restored on reload (priced against the cached snapshot). Tests: `test/sale/cartStore.test.ts` (9: TAKE OUT ₱1,000.00 → 100000 / VATable 89285 / VAT 10715, SC whole bill → 71428, DINE IN equals core's quote, qty 0 rejected, reload restores).
- Till Task 8 (Device pairing with a back-office pairing code, journal restore): `src/device/pairing.ts` (`getDevice`, `pair(code, deviceLabel)` → `POST /v1/pair`, then reconcile with the hub before storing the identity: hub has events and local is empty → page `/v1/tills/me/events` into the journal only (not the outbox) after `verifyChain`, so a reinstalled till continues its series; local behind or hashes differ → blocking error "This till's journal doesn't match the hub (local N, hub M) — call support"; both empty → normal start, no `till.initialized`). `PairingScreen` asks only for the `XXXXX-XXXXX` code and a device label (no PIN, no till picker; "Code not recognised", "Code expired — ask for a new one in the back office" in `role=alert`). New `src/boot.ts` + `App.tsx` shell: tab lock ("Till already open in another window"), persistent storage, pairing or journal verify + fold, hub client on the page origin (the hub serves the till), connectivity, outbox and master-data sync, cut-off from cached master data; StatusBar shows the live outbox count; device check and login are placeholders until Tasks 15 and 9. `src/db/instance.ts` shared Dexie handle. Tests: `test/device/pairing.test.tsx` (12), `e2e/pairing.spec.ts` (incl. 40-event restore and journal-behind-hub blocking error); harness spec now targets the pairing screen.
- Till Task 7 (Master data sync and cache): `src/sync/masterData.ts` (`createMasterData`, `useMasterData`, `refreshMasterData`, `getMasterData`, `startMasterDataSync`). Holds exactly one core `MasterDataSnapshot` in the `master` table (one row, single `put`); refreshes on boot, on reconnect and every 5 min with the cached version as `since`; 304, a down hub, or a snapshot failing the contract or core `validateMasterData` keeps the old cache (warning logged); the snapshot reference is stable per version so an open cart keeps its own. `src/screens/NoMasterDataScreen.tsx` ("Connect to the hub once to download the menu", "Try again"). Tests: `test/sync/masterData.test.ts` (7).
- Till Task 6 (Outbox forwarder): `src/sync/outbox.ts` (`createOutbox`, `startOutbox`, `outboxCount`, `useOutboxCount` via Dexie `liveQuery`). Sends up to 500 outbox rows in seq order (bodies read from the journal by seq), deletes an outbox row only when the hub acks its eventId `stored`/`duplicate`, resends `cursor.missing` seqs re-read from the journal, backs off 1 s → 60 s recording `attempts`/`lastError`, waits for connectivity to return when standalone and then drains at once, wakes after every append. A 409 conflict ("Hub has a different record for event N — call support") or 422 invalid event stops the loop with a blocking error and keeps the rows. A guard test fails if any `src/` code deletes or clears journal rows. Tests: `test/sync/outbox.test.ts` (12); `e2e/standalone-merge.spec.ts` written as `test.fixme` until the sales flow lands (Task 13).
- Till Task 5 (Hub client, connectivity state, fake hub): `src/sync/hubClient.ts` (`createHubClient(origin, token)`, one typed method per hub endpoint, every response parsed with the contract zod schemas, 5 s `AbortSignal.timeout`, `HubError {status, body, issues?}` incl. 2xx bodies that fail the schema, `HubUnreachable`, `classifyHubError`); `src/sync/connectivity.ts` (optimistic online, standalone after 2 failed `/v1/time` probes, 10 s polling, 2→60 s backoff, `clockSkewMs` = hub − local, `onChange`/`wake`, `configureHub`); `src/ui/StatusBar.tsx` (hub state, "N waiting to sync", print path, clock-skew warning > 5 min, `role=status` `aria-live=polite`). E2E: `e2e/fixtures/fakeHub.ts` serves the built till and `/v1/*` on one origin like the real hub (plain HTTP on 127.0.0.1 instead of a self-signed cert — localhost is a secure context), validates every request/response against the same contract, idempotent events with `(tillId, seq)` conflicts, cursor, events page, master/304, invoice lookup, print jobs with modes, offline toggle; `e2e/fixtures/seed.ts` Playwright fixture; Playwright `workers: 1`. Tests: `test/sync/connectivity.test.ts`, `test/ui/StatusBar.test.tsx` (15), `e2e/fakehub.spec.ts` (2).
- Till Task 4 (Local journal): Dexie DB `till` (`journal`, `outbox`, `master`, `device`, `drafts`, `printQueue`; no counters table — serials come from core's `foldTillState`). `createJournal(db, { identity, cutoff, now, newEventId })` → `appendEvents` allocates serials via core `nextSerial` and seals events with `makeEvent`/`sealEvent`/`applyEvent` inside one `rw` transaction over `journal`+`outbox`, serialized by a mutex (20 concurrent appends → serials 1..20); refolds if memory and disk disagree; a write failure raises the blocking screen and throws `JournalWriteError` with nothing persisted and memory unchanged (Review Focus 4); core `CoreError`s propagate unchanged. `verifyJournalAtBoot` (core `verifyChain`; raises "Journal integrity check failed — call support" and throws). `acquireTillLock` (Web Locks, Review Focus 2), `requestPersistentStorage`, `BlockingErrorScreen` + `blockingError` store, `uuidv7()` (`src/ids.ts`). Tests: `test/db/journal.test.ts` (13), `test/db/singleTab.test.ts` (5), `test/ids.test.ts` (3).
- Till Task 3 (Daylight tokens package, UI kit, Playwright harness): new `packages/daylight` (`@pos-base/daylight`, exports `tokens.css`, `fonts.css`, `base.css`; owns the three @fontsource dependencies, moved from till). `tokens.css` defines every agreed `--dl-*` token exactly plus extras (accent-hover/soft, danger-soft, success, scrim, space, text sizes); `fonts.css` imports latin subsets of Public Sans 400-700, Bricolage Grotesque 600/700, JetBrains Mono 400-600; `base.css` has body defaults, headings, 2px focus ring, mono tabular-nums. `apps/till/src/ui/`: `Button` (primary/quiet/danger, md >= 48px, xl >= 64px), `Keypad` (3-column grid of 64px keys, `Enter` accent, physical keys when the pad is focused, no double-fire of Enter on a focused key), `Dialog` (div-based, `role=dialog` `aria-modal` `aria-labelledby`, Tab trap, Esc closes, focus returns to opener, `initialFocusRef`), `Money` (core `formatPesos` with peso sign, mono tabular), `PinPad` (masked dots, 4-6 digits, submits at full length) and `ui.css`; `main.tsx` imports fonts, tokens, base and ui CSS; `App` is a small kit demo. Playwright: `apps/till/playwright.config.ts` (chromium, `vite preview` on 4173 after a build), `e2e/harness.spec.ts` (axe wcag2a/2aa/22aa zero violations, real-layout sizes via boundingBox, physical keypad, tokens applied). Vitest now only includes `test/**/*.test.{ts,tsx}`. Tests: `test/ui/tokens.test.ts` (16), `test/ui/kit.test.tsx` (22), e2e 4.
- Till Task 2 (Core and contract boundaries, "no money maths" guard): `apps/till/src/core.ts` re-exports 70+ names from `@pos-base/core` (plan + manager additions: `InvoiceLine`, `SeriesKind`, `TenderKind`, id types, `IsoTimestamp`, `PrintBlock`, `ChainResult`, `validateMasterData`, `EVENT_TYPES`, `add`, `sub`, `sum`, `ZERO`); `src/contracts.ts` holds provisional zod schemas for hub (TimeResponse, PairRequest/Response/Error, TillIdentity, EventsRequest/Response/Conflict/Invalid, TillEventsPage/Cursor, MasterResponse, InvoiceLookupResponse, PrintRequest/JobStatus/ResolveRequest, PrintJobState, PrinterFault) and print helper (HelperHello/PrintRequest/PrintResult, PrinterStatusRequest/Result, HELPER_PORT 9123); core-typed fields use `z.custom<T>()` wrapping `validateEvent` and `validateMasterData`; HelperPrintRequest validates port 1–65535 and base64-decoded bytes ≤ 256 KiB. Guard test `test/guard.test.ts` reads every `src/**/*.ts(x)` except core.ts/contracts.ts and fails on `@pos-base/core`, `@pos-base/hub`, `@pos-base/print-helper`, `Math.round|floor|trunc`, `toFixed(`, `* 0.`, `/ 1.12`, `* 100`, `/ 100`, `bcrypt`. Test `test/core-surface.test.ts` asserts each exported value is defined. Test `test/contracts.test.ts` (14 tests) validates: 501 events rejected, PrintRequest without jobId rejected, bad validateEvent rejected, HelperPrintRequest port/base64 validation, round-trip of KNOWN_EVENT and sampleMaster. All green: 18 tests pass, typecheck clean, eslint clean.
- Till Task 1 (Scaffold apps/till): React 19 + TypeScript Vite app with Vitest + Testing Library (jsdom, fake-indexeddb), Playwright, Dexie, React Router, zod, Daylight fonts. Package.json exports `@pos-base/till` with scripts `dev`, `build` (tsc + vite), `preview`, `test` (vitest), `test:e2e` (playwright), `typecheck`, `lint` (eslint). tsconfig extends base with `module: ESNext`, `moduleResolution: Bundler`, `jsx: react-jsx`, `lib: ES2022/DOM/DOM.Iterable`, `noEmit: true`. ESLint: app config updated to lint `**/*.{ts,tsx}` with `eslint-plugin-react-hooks` for apps/till. Vitest: jsdom + fake-indexeddb setup. Vite: PWA plugin configured (manifest, precache). Smoke test: renders `<main>`. Core-resolves test: imports `formatPesos`, `centavos` from `@pos-base/core` and verifies output `₱1,234.50`. All tests pass, build succeeds, typecheck clean, lint clean, core tests unchanged.

## 2026-12-07

- Orchestrator verified core on `r1-build`: 286 tests pass, typecheck and lint clean, Prettier
  clean; the ₱1,000 SC invoice snapshot matches the handwritten note (VAT-exempt 892.85, less
  VAT 107.15, SC 178.57, due 714.28). Started the till, hub, cloud and print-helper builds, each
  in its own git worktree off `r1-build` (merged back after review). `.gitignore`: ignore
  `.claude/worktrees/`.
- Graph: `graphify update .` after the core build (1,300 nodes, 3,884 edges, 53 communities).
- Core Task 23 (Public API, fixtures, end-to-end day): `src/index.ts` public surface pinned in `test/api-surface.test.ts` (exact sorted export list plus a required-names subset check); low-level ESC/POS layout helpers (`wrapText`, `padRow`, `center`, `rightAlign`, `mapToCodepage`) are no longer public; `EVENT_TYPES` is `Object.freeze`d. `@pos-base/core/testing` gains `sampleCarts()` (dineInAdoboRice 65999, takeOutAdoboRice 53000, noteOpen1000 100000 / SC whole-bill 71428, groupOpen1000 100000 / 1 PWD per-head 92857, beerTakeOut 24000). `test/e2e-day.test.ts`: full day from `till.initialized` (GT 29299189660, Z counter 4) through 5 live sales, training, line void, invoice void, refund, X, shift close and Z; GT = 29299189660 + live gross, Z counter 5, serials 1..5 gapless, `Z_REQUIRED` before Z and sale accepted after, all printable events render, EJ ends `CHAIN OK`. Coverage thresholds (lines 95) for `src/money`, `src/tax`, `src/readings` in `vitest.config.ts` (actual 100 / 100 / 98.1), run via `test:coverage`. Tests: 13 added (286 total).
- Core Task 22 (`printDocFor` and electronic-journal text): `src/receipts/print-doc-for.ts` — single dispatch from a journal event to a `PrintDoc` (sale -> sales invoice, void/refund -> adjustment slip using the original from `invoiceById`, X/Z -> reading report, drawer -> one drawer block; `kickDrawer` appends one drawer block after the cut; anything else, or a missing original, throws `NOT_PRINTABLE`). `src/journal/ej-text.ts` — `renderJournalText` plain-text journal, one block per event (`#seq`, time, type, `TRAINING`, document no./amounts), ending `CHAIN OK` or `CHAIN BROKEN AT <seq>`. Task 15 fixture day moved to shared `test/fixtures/fixture-day.ts` (x.test.ts values unchanged). Tests: `test/receipts/print-doc-for.test.ts` (8), `test/journal/ej-text.test.ts` (6, one snapshot).
- Core Task 21 (X / Z report layout): `src/receipts/reading-report.ts` (`readingReportDoc`) — `X READING` / `Z READING`, till, business date, from–to, X reading no. (+ shift) or `Z Counter` and `Reset Counter` on every Z; Gross Sales through Net Sales incl. `VAT on Service Charge`, VAT split, tenders (names mapped from master by id), sales categories, counts incl. `Training transactions` (count only), beg./end SI, void and refund slip numbers (`-` when absent); Z only: `Old Grand Total` / `New Grand Total` bold; `REPRINT` banners. Scan 13 Z replay prints `293,199,834.60`. Tests: `test/receipts/reading-report.test.ts` (6, snapshots at 48 and 42 plus an X).
- Core Task 20 (Void / refund slip layout, built in parallel with Task 16): `src/receipts/adjustment-slip.ts` (`adjustmentSlipDoc`) — `VOID SLIP` / `REFUND SLIP` with own slip number, `Ref SI No.`, reason, supervisor, cashier, affected lines, reversed totals incl. VAT breakdown, SC/PWD and service charge, tenders handed back, `Customer` and `Supervisor` signature lines, `REPRINT` banners; training slips use the `T-` number and TRAINING banners. Tests: `test/receipts/adjustment-slip.test.ts` (7, snapshots at 42 and 48).
- Core Task 16 (Z reading, grand total, counters): `computeZReading` in `src/readings/compute.ts`; totals as X over events since the previous Z, `zCounter = state.zCounter + 1`, `gtResetCounter` copied, `newGrandTotal = old + grossSales`; throws TRAINING_ONLY in training. Scan 13 replay 29299189660 + 20793800 = 29319983460, scan 14 replay 28729465381 + 19858700 = 28749324081 with net 18908200 (scan lines: Senior Citizen 1,857.00 → `scDiscount`; Total of Other Discount 7,648.00 — PWD 1,908.00 plus promo discounts — → `pwdDiscount`, R1's only non-SC discount field). Tests: `test/readings/z.test.ts` (7).
- Core Task 15 (X reading maths and shift cash, built in parallel with Task 14): `src/readings/compute.ts` (`computeXReading`, `computeShiftCash`, `windowEvents`). Per-invoice totals summed (C16); training events excluded from every sum and range, counted only in `counts.trainingEvents`; tender totals net of change. Fixture day: gross 187000, voids 27000, refunds 5500, net 131927, VATable 74999 / VAT 9001 / exempt 92285, trainingEvents 4; shift cash ₱2,000 float + ₱700 cash sale = 265999 (round 5 service-charge VAT). Tests: `test/readings/x.test.ts` (10).
- Core Task 14 (Void and refund effects): `src/adjustments/{void,refund}.ts` (`canVoidLine`, `voidInvoice` -> ALREADY_VOIDED / SUPERVISOR_REQUIRED / VOID_AFTER_Z / TRAINING_ONLY / NOT_IN_TRAINING, `computeRefund` = totals(remaining before) - totals(remaining after) on the original unit prices, same SC/PWD holders and category) and shared `totalsForLines` in `src/invoice/build.ts` (quoteCart now uses it). TAKE OUT P530 refund of 1 ADOBO -> 24000 / vatable 21429 / VAT 2571; DINE IN refund 27499 incl. SC 2232 + VAT 267; per-head P1,000 full refund 92857; property: full refund equals void totals. Tests: `test/adjustments/` (13).
- Core Task 19 (Sales invoice layout, built in parallel with Task 13): `src/receipts/sales-invoice.ts` (`salesInvoiceDoc`) and shared header/footer/banner helpers in `src/receipts/common.ts`. BIR order per the decision record's "Printed receipt" row; `VAT on Service Charge` row after `Service Charge 10%` (round 5); all four VAT lines always printed; SC/PWD block with signature line per holder; training replaces the title with `TRAINING — NOT A SALES INVOICE` top and bottom and `SI No.` with `Training No.`. Deviation: the training banner is double-height rather than double-size so the 30-character line fits on one line at 42/48 columns. Tests: `test/receipts/sales-invoice.test.ts` (8, snapshots at 48 and 42).
- Core Task 13 (Till state fold, serials, training state): `src/journal/till-state.ts` (`TillState`, `initialTillState`, pure `applyEvent`, `foldTillState`, `nextSerial`; chain continuity -> `CHAIN_BROKEN`; live sale/void/refund advance `invoice`/`void`/`refund` series, training uses its own `training` series and never touches GT, counters or open business date; `reading.x`/`reading.z` while training -> `TRAINING_ONLY`; `till.initialized` seeds carried GT 28729465381 and reset counter). Added `sealAll` and `fixedClock` to `@pos-base/core/testing`. Tests: `test/journal/till-state.test.ts`.
- Core Task 17 (PIN hash and pairing code, built in parallel with Task 12): `src/auth/pin.ts` (no imports, WebCrypto PBKDF2-SHA256, format `pbkdf2-sha256$210000$<salt b64url>$<hash b64url>`; `hashPin`, `verifyPin` constant-time and never throws, `parsePinHash` requires ≥100000 iterations and ≥16-byte salt) and `src/auth/pairing.ts` (Crockford `normalizePairingCode`, `pairingCodeHash` = sha-256 hex). Known vectors cross-checked with node:crypto; fixture users now carry frozen PIN hashes (1001/2580, 2001/1470, 3001/3690) and `KNOWN_PIN_HASH` is exported from `@pos-base/core/testing`. Tests: `test/auth/` (11).
- Core Task 12 (Journal envelope, canonical JSON, hash chain, validation): `src/journal/{events,canonical,chain,validate,factories}.ts` (`EVENT_TYPES` x14, `PayloadByType`, `JournalEvent`, `canonicalJson` sorted keys/no whitespace and throws on undefined/NaN/Infinity/Map/Date, `hashEvent` SHA-256 via noble, `sealEvent`, `verifyChain` -> hash/prevHash/seq/till, `validateEvent`, `makeEvent`) plus types-only `src/readings/types.ts` (`ReadingTotals`, `XReading`, `ZReading`; maths in Task 15). Frozen known-answer vector `KNOWN_EVENT` / `KNOWN_EVENT_HASH` (375a09d0...9365) exported from `@pos-base/core/testing`, cross-checked against node:crypto. Tests: `test/journal/journal.test.ts` (21).
- Core Task 18 (ESC/POS encoder, built early in parallel with Task 10): `src/escpos/{commands,doc,layout}.ts` — `PrintDoc` blocks to ESC/POS bytes (`renderBytes`: init `1B 40`, PC437 `1B 74 00`, align/bold/size set and reset per block, partial cut `1D 56 42 00`) and text lines (`renderText`), `drawerKickBytes` (`1B 70 00 19 FA`), PC437 mapping (₱→P, ñ/Ñ→A4/A5, dashes→-), wrap/pad helpers. Tests: `test/escpos/escpos.test.ts` (22).
- Core Task 11 (Business day and Z gating): `src/time/business-day.ts` (`businessDateFor` converts to +08:00 and applies the store's fixed cut-off — exactly at the cut-off is the new day; 2026-12-06 01:30 with cut-off 05:00 -> 2026-12-05; `assertCanSell` throws `Z_REQUIRED` when a live till's open day is older than the sale's business date, no-op in training). Tests: `test/time/business-day.test.ts` (15).
- Core Task 10 (Invoice model, payments, serial format): `src/invoice/{types,build,payments,serial}.ts` (`Invoice`, `Payment`, `quoteCart`, `buildInvoice`, `settlePayments`, `suggestCash`, `formatSerial`, `formatDocumentNo`; ADOBO x2 + RICE x2 DINE IN -> gross 60000, vatable 53571, VAT 6429, service charge 5357 + VAT 642, totalDue 65999 (round 5), cash P700 -> change 4001; change only from `allowsChange` tenders, else `OVERPAY_NON_CASH`; `REFERENCE_REQUIRED`; training -> `T-000012`). Tests: `test/invoice/` (18, incl. 1,000-run identity property).
- Core Task 9 (Service charge per sales category): `src/tax/service-charge.ts` (`serviceChargeBase`, `serviceChargeFor`; base = exclusiveOf(regular vatable) + regular exempt + zero-rated, one rounding, VAT on the charge via `applyBp`; P1,000 DINE IN 10% -> base 89285, charge 8928, VAT 1071; 4 diners/1 SC -> 6696 / 803; SC whole bill -> 0). Tests: `test/tax/service-charge.test.ts` (9).
- Core Task 8 (SC/PWD per-head group share): `applyScPwd` per-head mode (`share_c = roundCentavos(eligibleGross_c x holderCount, diners)` per kind and class; holders must be 1..diners; P1,000/4 diners/1 SC -> share 25000, base 22321, discount 4464, due 92857). Fix from Task 7 review: the regular remainder is now `grossByClass(all lines) - shares`, split once per class, and exposed as `totals.regularByClass` for Task 9. Tests: `test/tax/sc-pwd.per-head.test.ts`.
- Core Task 7 (SC/PWD whole bill): `src/tax/sc-pwd.ts` (`applyScPwd`, `dueBeforeServiceCharge`; per-class step-wise truncation, base reported in `vatExemptSales`; P1,000 SC -> base 89285, VAT removed 10715, discount 17857, due 71428) plus `ScPwdHolder`/`ScPwdDetails` types. Per-head mode throws until Task 8. Tests: `test/tax/sc-pwd.whole.test.ts` (9).
- Core Task 6 (Tax split by class, no discounts): `src/tax/split.ts` (`grossByClass`, `splitGrossByClass`, `splitByTaxClass`; sums gross per class then splits once per invoice, `vatAmount = ΣvatableGross − vatableSales`; P1,000 -> 89285 / 10715, 3 x P333.33 -> 89284 / 10715, half-up P1,000 -> 89286 / 10714) and `src/invoice/types.ts` (`InvoiceLine`, `InvoiceTotals`). Tests in `test/tax/` (10).
- Core Task 5 (Catalog types, master data, price resolution, till snapshot): `src/catalog/{types,master-data,pricing}.ts`
  (all id/master-data types plus `CartLine`/`Cart`; hand-written `validateStoreMasterData` /
  `validateMasterData` with path errors such as `plus[2].prices: length must be 10`; `tillSnapshot`
  throws `UNKNOWN_TILL`; `resolveLinePrice`: inactive -> `UNKNOWN_PLU`, open price or
  `prices[level-1]`, null -> `NO_PRICE`, category `taxClassOverride` wins). Fixtures
  `sampleStoreMaster()` / `sampleMaster()` in `src/testing/index.ts` (user `pinHash` null until
  Task 17). ADOBO is 25000 dine-in / 24000 take-out. Tests in `test/catalog/` (26).
- Core Task 4 (Tax settings): `src/settings/tax-settings.ts` (`TaxSettings`, frozen
  `DEFAULT_PH_TAX_SETTINGS` = 1200 / 2000 / 2000 bp, truncate; `validateTaxSettings` checks bp fields
  are integers in [0, 10000], rounding is truncate or half-up, and rejects any unknown key, so a
  retired `vatAmountMethod` is refused by name). 0 % VAT is valid. Tests in `test/settings/` (10).
- Core Task 3 (Money and rounding): `src/money/centavos.ts` (`Centavos`, `BasisPoints`, `centavos`,
  `bp`, `ZERO`, `add`, `sub`, `sum`, `neg`, `mulQty`, `parsePesos`, `formatPesos`) and
  `src/money/rounding.ts` (`RoundingMode`, `roundCentavos`, `applyBp`, `exclusiveOf`, BigInt-exact;
  half-up is half away from zero). Key numbers: ₱1,000 at 12 % truncates to 89285 (half-up 89286),
  20 % of 89285 = 17857; exact at gross 10^13. Tests in `test/money/` (18, incl. fast-check bound).
- Core Task 2 (`packages/core` skeleton + purity guard): `package.json` with exports for `.` and
  `./testing`; `tsconfig.json` extending base config with `lib: ["ES2022", "DOM"]` and types;
  `vitest.config.ts`; `src/errors.ts` with `CoreError` class and 20 error codes;
  `test/purity.test.ts` with 10 assertions verifying ESLint rules enforce no I/O, clock, or
  randomness in core (8 rules: `no-restricted-imports`, `no-restricted-globals`,
  `no-restricted-syntax`); ESLint override for `src/auth/pin.ts` allows `crypto.subtle`.
  Verified: `corepack pnpm -F @pos-base/core test` (10 pass), `typecheck` (0 errors), `lint` and
  `format` (all pass).
- Core Task 1 (Monorepo scaffold): `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`,
  `eslint.config.js`, `.prettierrc.json`, `.nvmrc` (Node 22), `vitest.workspace.ts`,
  `.prettierignore`; modified `.gitignore`. Scripts: `build`, `test`, `typecheck`, `lint`,
  `format`. Verified: `corepack pnpm install && corepack pnpm lint && corepack pnpm format`
  → exit 0.
- Core plan: U1 resolved (service charge is VATable); Task 9 step 3 unblocked with worked example.
- Round 5 recorded: VAT applies to the service charge (from the user's "base everything on the
  manual" instruction and the Raptor receipt example), Cloudflare for hub DNS (domain pending).
  Added the user's standing rule to follow the manual to the decision record.
- Decision board: an old tab now shows a warning and stops accepting picks when a newer round is
  published (picks were lost to stale tabs in rounds 2 and 5). Template
  `.claude/skills/major-build/assets/decision-board.html`; the skill now says to write
  `board/current {round}` after each publish. Republished as Version 7 (round 6, all decided).
- Published round 5 on the board (Version 6): VAT on the service charge, and the DNS host for
  hub addresses. Raised by the plan-alignment manager. Sources: `docs/decisions/board/r5-new.json`,
  `make_r5.py`, `board-r5.json`.
- `.gitignore`: ignore graphify's dated graph backups (`graphify-out/YYYY-MM-DD/`) and label
  signature files; they are local caches written by `graphify update`.
- Brought the release 1 plans in line with decision rounds 1–4 and the reconciliation section
  (Opus manager). Each plan's "Open decisions" is now a "Decided" section quoting the outcome.
  - `r1-core.md` (23 tasks): canonical types for every workstream (`StoreMasterData`,
    `MasterDataSnapshot`, one `JournalEvent` envelope with `businessId`, gapless `seq`, `training`
    flag, 14 event kinds with a mapping table from the old till/hub/cloud names); VAT = total −
    VATable (₱1,000 → 892.85 / 107.15); new service-charge task (% per sales category, VAT-exclusive
    base, not on the SC/PWD share); training mode (own `T-` counter, "TRAINING — NOT A SALES
    INVOICE", never in readings); void/refund own series; PBKDF2 PIN format and pairing-code hash;
    `printDocFor` and EJ text; mixed SC+PWD holders; new **Build order** section across all five plans.
  - `r1-till.md` (24 tasks): uses core and `@pos-base/hub/contract` names only; pairing by
    backoffice code with journal restore; prints via hub, then the print helper, then a queue;
    new training-mode task; iPhone/iPad refused; creates `packages/daylight/tokens.css`.
  - `r1-hub.md` (27 tasks): `seq` not `tillSeq`; contract at `apps/hub/contract`; pairing codes
    instead of manager PIN; hub is a Supabase Auth user claimed with a one-time code; real HTTPS
    address with hub-side ACME; signed self-updating bundles unblocked; shared
    `packages/escpos-transport`; ships print helper installers.
  - `r1-cloud.md` (26 tasks): sign-up disabled, platform admins, `invite-owner`; service charge per
    category; one menu per business; tenders, void reasons, printers, pairing codes, hubs, hub
    address/DNS and release storage added; PBKDF2 PINs via Edge Function (no bcrypt); GT
    continuity failures stored and flagged instead of rejected.
  - New `r1-print-helper.md` (12 tasks): Node single-file helper for Windows/Linux PCs and a small
    Kotlin Android app, one loopback HTTP contract on `127.0.0.1:9123`, shared conformance suite.
  - Every task that changes files now ends with "Log the change in docs/CHANGELOG.md (newest
    first) and keep docs/PROGRESS.md current".
  - Open for the orchestrator: VAT on the service charge itself (U1) and the DNS provider/domain
    for hub addresses (U2).
- Round 4 decided: tills are PCs and Android tablets; the print helper stays. Recorded in the
  decision record. An Opus manager is updating the four release 1 plans to match rounds 3–4.
- Read round 3 picks from the board and recorded them in the decision record. All
  recommended except hub-down printing (user picked the print helper on each till) and a
  question on whether that works on mobile.
- Published round 4 on the board (Version 5): one question, which devices must work as tills,
  following up the mobile question. Board sources: `docs/decisions/board/r4-new.json`,
  `make_r4.py`, `board-r4.json`.
- Added this change log and a "Documentation" rule in `CLAUDE.md`; from now on every change is logged here.
- Updated `docs/PROGRESS.md` to the current state.

## 2026-12-07 — commit "Map source docs, record decisions and plan release 1"

- First commit and push to `github.com/dev-hvstle/pos-base` (private), branch `main`.
- Added `docs/PROGRESS.md` handoff, a project copy of the major-build skill in
  `.claude/skills/major-build/`, and the decision board sources in `docs/decisions/board/`.

## 2026-12-05

- Recorded the release 1 screen calls (user took the recommendations without a board round).
- Wrote `docs/specs/2026-12-05-release-1-design.md`.
- Four Opus managers wrote the release 1 plans in `docs/plans/` (core, till, hub, cloud).
- Added the cross-plan reconciliation section to the release 1 design.
- Published round 3 on the board (Version 4).

## 2026-12-04

- Round 2 picks recorded. Major-build skill: added "tell the user to reload the board tab"
  after picks were lost to a stale tab.

## 2026-12-03

- Created the major-build skill and the decision board; round 1 published and recorded.
- Fixed the board overwriting feedback while typing.

## 2026-11-28

- Installed graphify and built the knowledge graph of `docs/manual/`; excluded four
  non-POS scans (one personal) from the graph and from git.
