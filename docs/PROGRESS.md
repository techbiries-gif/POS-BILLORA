# pos-base — progress and handoff

Last updated 2026-12-11 (release 1 built, integrated, reviewed three times and merged to `main`; board round 10 — release 2 planning — open). Read this first when picking the project up on another machine.

## What this project is

A point-of-sale system for **Philippine restaurants**, sold as one cloud product to many
outlets. It is modelled on the Raptor POS functional spec (written for Changi Airport,
Singapore) and adapted to Philippine rules: 12 % VAT, the 20 % SC/PWD discount on the
VAT-exclusive base, and BIR sales-machine accreditation.

No product code exists yet. Everything so far is source mapping, decisions and plans.

## Where things are

| Path | What it is |
|------|------------|
| `docs/manual/` | Scanned source documents (see below) |
| `graphify-out/` | Knowledge graph of the scans: `graph.json`, `GRAPH_REPORT.md`, `graph.html` |
| `docs/decisions/2026-12-03-pos-foundations.md` | **Decision record** — every decision the user made, by round. Append only. |
| `docs/decisions/board/` | Source files for the decision board (board JSON per round, mockups, build scripts) |
| `docs/specs/2026-12-05-release-1-design.md` | Release 1 scope, architecture, and the cross-plan reconciliation rules |
| `docs/plans/2026-12-05-r1-{core,till,hub,cloud,print-helper}.md` | Release 1 implementation plans, one per workstream; build order is in `r1-core.md` |
| `.claude/skills/major-build/` | The team workflow skill (copy of `~/.claude/skills/major-build/`) |
| `CLAUDE.md` | Project rules (query the graph before grepping) |
| `docs/CHANGELOG.md` | Every change to the repo, newest first — update it with every change |

## 1. Source documents and the knowledge graph (done 2026-11-28)

`docs/manual/` holds three sets of scans:

- `general/` — Raptor Functional Specifications v1.1 (Changi Airport). `Image (n).jpg` is
  roughly spec page n+1. Covers FO1–FO34 plus Appendix A (Changi-only: customer info,
  Changi Rewards, FX rates).
- `checklist/` — BIR Annex E sales-machine accreditation checklist (electronic journal,
  non-resettable grand total, 3-year retention, VAT/non-VAT reports).
- `permits/` — Philippine permit forms plus handwritten requirement notes (Image 12: PEZA,
  DAT file, SC/PWD 20 % on the VAT-exclusive base; Image 15: PWD auto-compute toggle).

These were extracted with **graphify** into a graph of 560 nodes, 1,480 edges and 15
communities. Use it before reading raw scans:

```
graphify query "<question>"
graphify explain "<concept>"
graphify path "<A>" "<B>"
graphify section "<heading>"
graphify update .        # after code changes (no API cost)
```

Four scans that are not POS documents (one is a personal birth certificate) are excluded
from the graph and from git via `.graphifyignore` and `.gitignore`:
`general/Image (104).jpg`, `(105)`, `(148)`, `permits/Image (16).jpg`. They stay on the
original laptop only.

Key domain facts: the **PLU** is the core item entity with 10 sell price levels; the
**sales category** picks which price level and which taxes apply.

## 2. How we work: the major-build skill

The user set a standing workflow for all major work, saved as the `major-build` skill:

- **Team:** orchestrator = main session (Fable preferred: `/model fable`); managers = Opus
  subagents, one per workstream; executors = Sonnet for code/UI/tests, Haiku for mechanical
  work. Never use fork agents for these (forks ignore the model setting).
- **Decisions:** every decision that changes what gets built gets exactly 3 options with one
  recommended, sub-decisions at most 2 levels deep, and a high-fidelity mockup for each
  option of any visual decision.
- **Decision board:** a published artifact where the user picks and comments:
  https://claude.ai/artifact/8BjNbhVrGXKUyYi83jaJ6W
  - Picks are stored in the board's database, collection `picks` (doc id = decision id,
    fields `option`, `feedback`, `at`; `_general` = overall feedback). Read them with the
    ArtifactData tool, `action: "list"`.
  - New rounds: add the round's decisions as JSON, mark earlier ones decided
    (`docs/decisions/board/make_r3.py` shows how), build with
    `python3 .claude/skills/major-build/scripts/build_board.py board-rN.json board.html`, and
    republish to the same artifact URL (pass it as `url` from a new session; read it first).
  - Tell the user to **reload the board tab** after each new round — an old tab can't save
    picks for new questions (this happened in round 2).

To make the skill available everywhere on a new machine:
`cp -R .claude/skills/major-build ~/.claude/skills/` (it already works inside this repo as a
project skill).

## 3. Decisions so far

Full detail in the decision record. Summary:

**Round 1 (2026-12-03)**
- Audience: a product for many Philippine outlets; restaurants first; one cloud, many businesses.
- Tax: Philippines first, taxes as settings. SC/PWD amounts **truncated** like the handwritten
  note (892.85 → due 714.28) — not the recommended option; confirm with the BIR consultant.
- BIR accreditation: build to the checklist from day one.
- Devices: offline web app; everything works offline at the till; network ESC/POS printers
  through a local service.
- Scope: everything except the Changi-only parts (not the recommended option).
- Sales screen layout: search + keypad first (not the recommended option).

**Round 2 (2026-12-04)** — all recommended options
- A store hub (fanless N100-class mini PC); if it dies, tills sell standalone and merge back.
- TypeScript everywhere; Supabase for the cloud.
- Releases, compliance first: R1 selling, payments, invoices, SC/PWD, voids, X/Z, journal ·
  R2 tables, kitchen printing, modifiers, split bills · R3 promotions, happy hour, membership ·
  R4 stock, recipes, full reports, head office.
- Visual style: Daylight (light, deep green accent `#11705a`).

**Release 1 screens (2026-12-05)** — the user chose the orchestrator's recommendations
without a board round: BIR 80 mm sales invoice layout, one-key SC/PWD flow with per-head group
share, supervisor-PIN voids/refunds with slips, X any time and Z once per business day.

## 4. Release 1 planning (done 2026-12-05)

Four Opus managers wrote plans in parallel (91 tasks: 81 Sonnet, 10 Haiku):

| Plan | Tasks | Covers |
|------|-------|--------|
| `r1-core.md` | 20 | Monorepo scaffold; pure domain logic: money in centavos, tax engine, SC/PWD, invoices, hash-chained journal, X/Z maths, ESC/POS layouts. Tests replay the handwritten note and the scanned Z reports. |
| `r1-till.md` | 23 | React PWA: PIN login, shifts, sales screen, payment, SC/PWD, voids/refunds, readings, offline outbox; Playwright and accessibility tests. |
| `r1-hub.md` | 27 | Node + SQLite store hub: pairing, idempotent journal, printing and printer simulator, two-way sync, standalone merge, power-cut safety, restore, installer and updater. |
| `r1-cloud.md` | 21 | Supabase schema with row-level security per business, hub sync RPCs, and the back office (setup, PLUs with CSV import, users/PINs, daily sales). |

The plans were written in parallel, so they disagree in places. The **"Cross-plan
reconciliation"** section of the release 1 design doc settles those differences and takes
precedence: one event envelope owned by core (`eventId` UUIDv7, gapless per-till `seq`, hash
chain), PBKDF2-SHA256 PIN hashes, pairing codes from the back office, both reset counters
printed on the Z reading.

## 5. Where we are now — next steps

**Core build on branch `r1-build`: Tasks 1–23 done** (monorepo scaffold, core skeleton + purity guard, money and rounding, tax settings, catalog and master data, tax split by class, SC/PWD whole bill, SC/PWD per-head (PWD share capped at gross minus SC share so half-up rounding cannot over-claim), service charge, invoice model and payments, business day, journal envelope and hash chain, till state fold, void and refund effects, X reading and shift cash, Z reading and grand total, PIN and pairing-code hashes, ESC/POS encoder, sales invoice layout, void/refund slips, X/Z report layout, printDocFor and electronic-journal text, public API surface and end-to-end day).

**Pre-merge review fix (2026-12-11): refunds use the sale's own service-charge rate and tax settings.** The invoice carries a never-printed `pricingBasis` frozen at sale time; `computeRefund(invoice, lines, alreadyRefunded)` uses only that, so a later change to the service charge, VAT rate, rounding or a deleted category cannot change a refund, and a full refund equals `invoice.totals` exactly.

**Till build on branch `r1-till`: Tasks 1–24 done (all) — 289 unit tests, 36 e2e, typecheck and lint clean.** Hub and print-helper contracts are provisional zod stand-ins in `apps/till/src/contracts.ts` until hub H6 / helper P2 merge; e2e uses an in-process fake hub and fake print helper. Details per task in `docs/CHANGELOG.md`.

**Hub build (`apps/hub`, `packages/escpos-transport`, hub worktree branched from `r1-build`): Tasks done: 1–27 (all). Cloud is faked (`FakeCloud`), printers use the simulator; systemd, self-updater and certificate renewal are tested against fakes only.** Whole repo: 601 tests pass (core 286, escpos-transport 19, hub 296; 7 skipped), typecheck and lint clean; `pnpm --filter @pos-base/hub test:slow` (25 SIGKILL cycles) passes. Not exercised on the build Mac: real Supabase (live contract test skipped without `SUPABASE_TEST_URL`), real Let's Encrypt issuance, `systemd-analyze verify`, the ubuntu:24.04 installer container test, `systemctl`/ufw/apt/useradd, the Node linux-x64 runtime + linux better-sqlite3 in the bundle, and a physical printer (the hub LAN e2e now runs one real `apps/print-helper` process per till, started from source via `apps/print-helper/test-support/start-helper.ts`, printing to printer simulators bound to this machine's private IPv4; it skips if there is none). Open for the hub: how the compiled bundle runs `@pos-base/core` (core ships TypeScript source; recommend an esbuild bundle of the hub into `app/`), the hub domain (round 5), the production release signing key. The hub now uses `@pos-base/cloud-contract` and treats cloud 403 `not_a_hub` like 401 (integration done after merge; hub 307 tests +7 skipped).

**Cloud build (`r1-cloud.md`, branched from `r1-build`): Task 1 done (Supabase scaffold, pgTAP helpers, local `db:test` runner on plain PostgreSQL because Docker is not available); Task 2 tenancy and RLS helpers; Task 3 stores, printers, tills; Task 17 back office scaffold (placeholder packages/daylight); Task 4 settings and create_business; Task 21 CSV import parser; Task 5 catalog and import_plus; Task 20 app shell and business setup; Task 6 staff and set-staff-pin; Task 7 till pairing codes; Task 19 platform admin screens; Task 8 hub_masterdata; Task 9 journal and hub sync RPCs; Task 22 menu and prices screens; Task 10 Z-reading history; Task 24 staff and PIN screens; Task 15 cloud-contract; Task 12 hubs and hub-credential; Task 25 daily sales and Z history; Task 14 hub releases and snapshots; Task 13 hub address; Task 18 invite-owner; Task 23 stores, tills, pairing and hub panel; Task 11 RLS coverage and matrix; Task 16 demo seed; Task 26 CI (not yet run: branch not pushed); graph updated.**

**Integration Task 5 (back office <-> cloud): done.** The back office client is typed against the real schema (`@pos-base/cloud-contract` `Database`), two real mismatches fixed (PLU price upsert refused by column grants; store address sent as null), and a DB-backed contract test runs its queries as owner and platform admin. No migration needed.

**Integration Task 1 (till contracts): done.** The till no longer carries provisional stand-ins: `apps/till/src/contracts.ts` only re-exports `@pos-base/hub/contract` and `@pos-base/print-helper/contract` (guard test allows exactly those two entries and forbids the hub root, which is the Node server). The e2e fake hub and fake helper now behave like the real servers (status codes, error bodies, auth) and validate with the real schemas. Till: 320 unit tests, 37 e2e.

### Status summary (orchestrator, 2026-12-07)

- **All decisions are made** (rounds 1–5, see the decision record). Standing user rules: follow
  `docs/manual/` so it's legal (Philippine documents win over the Singapore Raptor spec); document
  every change here and in `docs/CHANGELOG.md`.
- **All five release 1 workstreams are built and merged into `r1-build`** (not merged to main):
  core 286 tests · till 289 unit + 36 e2e · hub 307 · print helper 131 · back office 117 ·
  Edge Function handlers 78 · cloud-contract 12 · database 573 (local PostgreSQL) — all verified
  by the orchestrator after each merge; typecheck, lint and format clean.
- **Integration: done** (7 commits, c36049d..a374811), re-verified by the orchestrator on
  2026-12-07: core 286 · escpos-transport 19 · cloud-contract 12 · Edge Function handlers 78 ·
  print helper 133 (+2 skipped) · hub 311 (+7 skipped) · back office 124 · till 321 unit + 46 e2e ·
  database 573; typecheck, lint and format clean. The whole-system day
  (`apps/till/e2e/system-day.spec.ts`) runs the real hub process, till, print helper, printer
  simulator and FakeCloud through six sales, a void, a refund, a hub outage and catch-up, and the Z
  reading; till, hub and FakeCloud hold the same 25-event hash chain (32 since round 7 #1) and every printed document is
  byte-identical to core's rendering. Bugs it found and fixed: double drawer kick on the hub print
  path, hidden "Find" result in Transactions; plus back office price saving and store address.
- **Pre-merge fix (2026-12-11): lost hub reply never double-prints.** The till falls back to the print helper
  only after a certain connection failure; a timeout or other "may have reached the hub" failure keeps polling
  the job to the 30 s deadline and then asks "Did the invoice print?" (see CHANGELOG, pre-merge review fixes).
- **Round 7: done (2026-12-09, manager), verified on `r1-build`:** core 340 · escpos-transport 19 ·
  cloud-contract 12 · Edge Function handlers 78 · print helper 133 (+2 skipped) · hub 325 (+7 skipped) ·
  back office 136 · till 353 unit + 47 e2e · database 631; typecheck, lint and format clean.
  - #1 drawer opens: the till journals `drawer.opened` (sale/void/refund) with the `print.result` of a
    kicked job confirmed printed (hub or helper path), or an uncertain one settled as printed; X/Z "Drawer
    opens" is real. The whole-system day kicks the drawer 7 times (5 cash invoices, the cash void, the cash
    refund), so its Z shows 7 and the chain is 32 events. "No sale" is not in release 1 and was not added.
    Pre-merge fix: the hub drops the kick (flag and doc drawer block) on any attempt starting more than 30 s
    after enqueue (`PRINT_KICK_DEADLINE_MS`, shared with the till), so the drawer never opens unjournaled.
  - #2 re-pair block: see "Re-pairing a revoked till" below.
  - #3 printers: the back office and the database (`app.is_private_printer_host`, trigger
    `printers_check_host`) refuse printer addresses outside the local network, same rule as the print
    helper (now `isPrivateHost` in `@pos-base/core`). Existing rows are left alone until their host is edited.
  - #4 Macs and Chromebooks stay refused as tills; the refusal screen now points them to the back office.
- **Round 8: done (2026-12-10, manager), verified on `r1-build`:** core 363 · escpos-transport 19 ·
  cloud-contract 15 · Edge Function handlers 78 · print helper 133 (+2 skipped) · hub 341 (+7 skipped) ·
  back office 153 · till 396 unit + 52 e2e · database 764; typecheck, lint and format clean.
  - #1 retiring a till: see "Retiring a till" below.
  - #2 "No sale": a header key opens the drawer after a supervisor PIN and a reason (Change / Count /
    Other + note, max 60 characters). It prints an unnumbered "NO SALE" slip that carries the kick and says
    "THIS IS NOT AN OFFICIAL RECEIPT" (BIR checklist item 11; the Raptor spec has no no-sale page). The
    till fixes the would-be `drawer.opened` payload (reason `no-sale`, `noSaleReason`, `note`, `supervisorId`,
    `slipAt`) and event id first, prints from exactly that payload (hub or helper path), and journals it with
    its `print.result` only once the print is confirmed (or an uncertain job is settled as printed); core
    `printDocFor` rebuilds the slip byte for byte from the event. Failed or "did not print": nothing journaled.
    Follow-up: when the hub job is uncertain the dialog offers "It printed — mark done" or "No, it didn't
    print"; the latter calls the hub's resolve endpoint with `not_printed` (supervisor PIN), closing the job
    as `failed` with no reprint and no drawer kick.
    Refused without an open shift and in training (training never opens the drawer). X/Z "Drawer opens"
    counts it. A "Yes, it printed" the hub cannot prove (answer lost, status unreadable, or the helper's
    uncertain case) journals the open with `evidence: 'cashier'` (EJ "(cashier)"), so the count is never one
    short; a hub `printed` with `kicked:false` on a no-sale reports "drawer didn't open" and journals nothing
    (never a `print.result` without its `drawer.opened`). Tests: core `no-sale-slip.test.ts`, till `noSale.test.ts`, e2e `no-sale.spec.ts`.
  - #3 the 5,000-record re-pair cap stays (no change).
- **Board round 9 (done):** an owner can finish retiring a till that never sent a record and was never
  paired ("Finish retiring"); see "Retiring a till".
- **Pre-merge review fixes (2026-12-11, manager), verified on `r1-build`:** core 379 · escpos-transport 19 ·
  cloud-contract 16 · supabase handlers 80 · print helper 133 (+2 skipped) · hub 358 (+7 skipped) · back office 161 ·
  till 412 unit + 52 e2e · database 844; typecheck, lint and format clean. Details in the CHANGELOG.
  - Refunds recompute from the sale's frozen `pricingBasis` (service-charge rate, tax settings), never current master data.
  - A lost hub reply never double-prints: helper fallback only after a certain connection failure, else poll to
    the 30 s deadline and ask "Did … print?". Residual closed by the second review fixes (fix 1).
  - X/Z readings window by journal position, not time; a Z is refused while the till clock is behind the last event.
  - The hub drops the drawer kick on print attempts starting after `PRINT_KICK_DEADLINE_MS` (30 s).
  - A fresh pair of a till still in use is refused (`till_in_use`, nothing used up).
  - Per-head SC + PWD shares can never exceed the eligible gross.
  - The cloud recomputes every event hash and chain link before storing (`hash_mismatch`, `chain_break`).
  - X/Z VATable/VAT/VAT-exempt/zero-rated now net voids and refunds (the Philippine Z-reports in
    `docs/manual/permits` Image 13/14 add those lines up to net sales); the grand total still adds gross sales,
    as those reports do.
- **Second review fixes (2026-12-11, manager), verified on `r1-build`:** core 391 · escpos-transport 19 ·
  cloud-contract 16 · supabase handlers 80 · print helper 133 (+2 skipped) · hub 373 (+7 skipped) · back office 162 ·
  till 436 unit + 52 e2e (whole-system day still byte-matches, 7 drawer opens, 32 events) · database 853; typecheck,
  eslint and prettier clean. Details in the CHANGELOG; decisions in the decision record.
  - Fix 1 (double print): the helper prints an original only if connectivity said standalone before the first
    attempt; every failed hub POST waits out the deadline and asks "Did it print?"; "No" prints a no-kick REPRINT
    via the helper (queued if it can't). Cost: 30 s and one question per document while an outage is not yet seen.
  - Fix 2 (lock after a late sale): a sale or new shift dated the Z-read business day is refused (`Z_DONE_FOR_DAY`)
    until the configured cut-off; training exempt.
  - Fix 3 (cloud Z projection): keyed on the reading's business date; migration `20261211000500` repairs mis-keyed
    and dropped Zs; pgTAP 085.
  - Fix 4 (UTC times): `formatManila` in core; receipts, EJ, till, hub status page and back office show Manila time.
  - Fix 5 (kick deadline): the hub status carries `kicked` (hub migration 009); the till journals `drawer.opened`
    for a hub print only when it is true, and its deadline starts before the first POST. Helper path unchanged.
  - Fix 6 (reprint rates): invoices and void/refund slips print the sale's own rates (`pricingBasis`, renamed from
    `refundBasis`); invoices without it fall back to current settings.
  - Fix 7 (Z read before PIN): the Z re-checks state and re-reads the journal after the supervisor PIN.
  - Fix 8 (updater vs migrations): hub migrations are additive only (lint test, rule in `apps/hub/README.md`);
    rollback stops the service, restores the pre-swap snapshot only if no events were accepted, else keeps the
    newer DB and alerts `update_rollback_db_kept`.
- **Still simulated:** real Supabase/GoTrue/Deno (no Docker here), Cloudflare and Let's Encrypt,
  systemd/installer/updater on a real Linux mini PC, real printers, the Android app (written, not
  compiled — no JDK/Android SDK here), Windows/Linux helper binaries (built, not run).
- **Needed from the user:** the hub domain; later a Cloudflare token and zone id, Android signing
  keys and the hub release signing key.
- **Release 1 merged to `main` (2026-12-11)** after three pre-merge reviews and their fixes.
- **Next:** release 2 (tables, kitchen printing, modifiers, split bills). Board round 10 holds its
  28 decisions; plans are written once they're picked.

### Re-pairing a revoked till (round 7 #2, done)

When the hub stops recognising a till (token revoked, or answered `wrong_till` / `unauthorized`), any call the
till makes sets a saved "needs re-pair" flag. The till then shows a full-screen "This till needs to be paired
again" message (with the count of unsent sales) and nothing else is reachable; the outbox stops retrying but
keeps every journal event and outbox row. A manager issues a new code for THIS till in the back office and
types it in. Why it is safe: the journal is a per-till hash chain (till id, seq, hashes, MIN on receipts), so
the till never changes or re-labels an event. The re-pair request carries the till's `(seq, hash)` from the
last hub-acknowledged event to its last event, and the hub checks that BEFORE it uses the code or revokes the
till's other tokens: a code for a different till is refused (`pairing_code_wrong_till`), and a hub chain that
is not a prefix of the till's is refused (`journal_mismatch`, call support); neither burns the code, revokes a
token or counts as a failed attempt. So a replacement device that is now legitimately Till 2 is never knocked
out by a wrong re-pair. On success the till checks the identity (same till id and MIN), reconciles, stores the
new token, clears the flag and restarts the outbox, so the unsent sales go to the hub unchanged. If the page was not reloaded,
the signed-in session and the open shift survive (the shell re-mounts; an unfinished cart comes back only as far
as its saved draft); after a reload the till goes through the device check and login again (the shift is in the
journal, so it is still open). Open points: more than 5000 unsent records cannot be re-paired from the screen (it says to call support;
kept in round 8). A removed till is now "retiring" and can still be re-paired (round 8, below). Tests: hub `pairing-resume.test.ts`, till `repair.test.tsx`, e2e `repair.spec.ts`.
Pre-merge fix: a fresh pair (no resume) of a till that still has a live token is refused with `till_in_use`
(409, nothing used up) unless the hub's head report for it equals what the hub holds and is not older than
its last event; a replacement for a broken or lost device is a retired till plus a new till. Tests: hub
`pairing-in-use.test.ts`.

### Retiring a till (round 8 #1, done)

Goal: removing a till never loses an invoice (BIR: every invoice must reach the journal).

- **States** (`tills.status` in the cloud): `active` -> `retiring` -> `retired`. `tills.active` is now a
  generated column, `status <> 'retired'`, so a retiring till still gets pairing codes and hub master data.
  Existing inactive tills became `retiring`, since nothing proves they sent everything. API roles cannot
  update status directly; every change goes through an RPC and writes an append-only audit row
  (`till_status_events`: from, to, reason, actor and kind, the cloud's contiguous seq and the last reported head).
- **Remove** (owner or admin): `retire_till`, which moves active to retiring. The back office dialog shows,
  from `till_sync_overview`, how many sales on the till have not reached the hub (as of when the hub last
  saw it) and how many records are not yet in the cloud. "Keep till" (`cancel_till_retire`) moves it back
  to active, unless the cloud already holds the till's `till.retired`.
- **While retiring:**
  - The hub accepts the till's token, its events and re-pairing, like an active till.
  - The till refuses to start a new sale (a guard in the cart, not only the UI) and to open a new shift. A
    bill already started can be finished; voids, closing the shift, readings, reprints and sync still work.
  - The till shows the banner "This till is being retired. No new sales.", plus "Close the shift to finish
    retiring this till." while a shift is open.
  - The hub does not refuse "new" sales. A sale made offline before the till learned it is retiring is a
    sealed, chained invoice, and refusing it would break the chain and lose the invoice. Event times come
    from the till clock, so the till enforces the rule itself.
- **Sealing:** once the till is retiring, has no open shift, is not in training and the hub has acknowledged
  every record, the till journals one terminal event, `till.retired` (payload `lastInvoiceDocumentNo`). It
  then shows a full-screen block: "Finishing — sending the last records to the hub", then "This till has
  been retired. All its sales have been sent." The block takes priority over the re-pair screen. Nothing may
  follow `till.retired`: core's fold and `verifyChain` refuse it, the hub returns 409 `till_retired`, and the
  cloud rejects it with reason `till_retired`.
- **Retired:**
  - Automatic: when the cloud holds every seq from 1 through the `till.retired` seq, `hub_push_events` marks
    the till retired (`retired_by = 'till'`, `retired_final_seq`). A gap filled later still completes it.
    Why a terminal event: only the till knows its last seq. A reported head can be stale (offline sales after
    the report), so retiring on it could refuse later invoices.
  - Support override, for a dead or stolen till: `support_force_retire_till(till, reason)`, platform admin
    only, from retiring only, with a reason of at least 10 characters, audited. `support_reopen_till(till,
    reason)` undoes an override (back to retiring) so a till found again can still deliver its sales. It is
    refused once the cloud has a `till.retired` for that till.
  - The cloud still accepts events for a till retired by override, but the hub refuses that till (401).
- **Owner finish (round 9):** `owner_finish_unused_till_retire(till)`, owner only, from retiring only, when the
  cloud holds no records from the till and no pairing code was ever issued for it
  (`tills.pairing_code_first_issued_at`, permanent, API roles cannot write it). Audited in
  `till_status_events` (`retired_by = 'owner'`). Anything else still needs `support_force_retire_till`.
  Retiring for good deletes the till's pairing code, and the hub already refuses to pair a retired till.
  The back office shows the button from `till_sync_overview.can_finish_unused`. Tests: db `027`, back office
  `TillRetire.test.tsx`.
- **Counts:** the till sends `head: { seq, unsentSales }` with every `POST /v1/events`. The hub stores it in
  `till_seen` (migration 008) and reports `{ tillId, hubContiguousSeq, headSeq, unsentSales, lastSeenAt }`
  to `hub_report_tills` (table `till_sync_reports`). It reports when the figures change or every 5 minutes,
  and a failed report never blocks pushing events. A till that is not reachable cannot report, so the
  dialog always says when the till was last seen.
- **Round 8 follow-ups (2026-12-10):**
  - Lost reply on `till.retired`: the hub's 409 `till_retired` carries its stored `head` `{ seq, hash }`. A
    sealed till compares it with its own `till.retired`: equal means delivered (outbox rows removed, "retired"
    block), different or missing means the "call support" blocking error with the rows kept.
  - "Keep till" just as the till seals: `cancel_till_retire` raises `till_sealed`; the back office says "This
    till has already finished retiring and can't be kept. Set up a new till instead." (no grace period).
  - The up-to-5-minute delay before a till learns it is retiring is accepted (sales in that window are
    still sent).
- **Cloud verifies hashes (pre-merge review, 2026-12-11):** `hub_push_events` recomputes each event's hash
  (SHA-256 of the canonical envelope, same bytes as core) and checks the chain link both ways before storing;
  a bad event is rejected per event (`hash_mismatch`, `chain_break`) and the hub parks it with an alert. SQL,
  not an Edge Function, because the hub calls the RPC directly. Cross-checked against core by the generated
  `075_event_hash.test.sql`.
- **Tests:**
  - db `026_till_retire.test.sql`
  - hub `till-retire.test.ts`
  - till `test/retire/retire.test.tsx`
  - e2e `retire.spec.ts`: seal after closing the shift, and re-pair while retiring, then seal
  - back office `TillRetire.test.tsx`
  - core `till-retired.test.ts`

Open points for the BIR accreditation consultant: truncation rounding; the "SALES INVOICE" title
under the EOPT Act; training mode (banner double-height); VAT on the service charge; retention
beyond 3 years; an "other discount" totals field for promotions on the Z reading (release 3);
voiding a cash sale opens the drawer; reading reprints numbered `X-n`/`Z-n`; refunds paid back in
one tender only; the VAT-change confirmation wording in the back office; the "NO SALE" slip (business
header, till name/MIN, date and time, cashier, supervisor, reason and "THIS IS NOT AN OFFICIAL RECEIPT") is
unnumbered and non-fiscal, and is journaled as `drawer.opened` - does BIR want it numbered or logged anywhere else?
X/Z VATable, VAT, VAT-exempt and zero-rated sales now net voids and refunds. In the Rustan Z-reports the VAT lines
add up to net sales after SC/other discounts too; ours show VAT-exempt sales before the SC/PWD 20 % discount
(the discount is a separate line), so VATable + VAT + VAT-exempt + zero-rated does not equal Net Sales on our Z -
confirm which the BIR wants.
A cashier-confirmed drawer open (hub answer lost, "Yes, it printed", nothing proves the kick) is journaled as
`drawer.opened` with `evidence: 'cashier'`, shown "(cashier)" on the EJ and counted on the X/Z - is that acceptable to the BIR?
Selling after the Z reading (refused until the business-day cut-off; the manual is silent on it).

## Setting up on another machine

- `git clone https://github.com/dev-hvstle/pos-base.git`, then `git checkout r1-build` — all
  release 1 code is on that branch; `main` only has docs and plans.
- Node 22, then `corepack pnpm install` (pnpm runs through corepack; run every script as
  `corepack pnpm <script>`, e.g. `corepack pnpm -r test`, `corepack pnpm typecheck`,
  `corepack pnpm lint`, `corepack pnpm format`).
- Till browser tests: `corepack pnpm --filter @pos-base/till exec playwright install chromium`
  once, then `corepack pnpm --filter @pos-base/till test:e2e`.
- Database tests (`corepack pnpm db:test`) need a local PostgreSQL 16 on the default socket; they
  create and drop throwaway `pos_base_test*` databases. With Docker you can instead use
  `supabase start` / `supabase db reset`.

- Install graphify (`pip install graphifyy`, then `graphify` is on the PATH). The project hooks
  in `.claude/settings.json` call graphify by an absolute path from the original laptop
  (`/Library/Frameworks/Python.framework/Versions/3.14/bin/graphify`); edit that path if it
  differs on the new machine.
- `graphify-out/cache/` is not committed; the graph itself is, so queries work immediately.
- Claude's per-machine memory for this project doesn't travel with the repo; this file and the
  decision record carry the same information.

## Release 1 build — print helper

Branch `worktree-agent-a1122032660fd4c46` (from `r1-build`). Tasks 0–12 done. **Task 11 (till ↔ real helper
end-to-end) done during integration** on `r1-build`: `apps/till/e2e/helper-real.spec.ts`, 8 tests. `packages/escpos-transport` here is provisional (hub H10/H11 own it; theirs wins
on merge). Hub domain is the placeholder `example.invalid` until the real domain is given.

- Print helper (manager review): printer simulator `slow` mode now answers status queries (it waited for 32 bytes and never answered the 9-byte `DLE EOT` query).
- Print helper Task 7 (PC installers): Linux `--no-systemd` dry run tested here (7 tests; 131 pass in package); systemd path, PowerShell scripts and CI jobs `install-linux` / `install-windows` written, NOT run (no systemd/pwsh/Docker). `apps/print-helper/install/`.
- Print helper Task 10 (Android start on boot, stay alive, signed release APK): written, NOT compiled or run (no JDK/Gradle/Android SDK here); the Node manifest script `apps/print-helper-android/ci/add-apk-to-manifest.mjs` WAS run (4 tests pass). Boot receiver, restart on task removal, ask-once prompts, R8 + signed release build, `releaseApk` to `dist/pos-print-helper.apk`, CI `device-tests` and `release` jobs. Needs the repo secrets `POS_ANDROID_KEYSTORE_BASE64`, `POS_ANDROID_KEYSTORE_PASSWORD`, `POS_ANDROID_KEY_ALIAS`, `POS_ANDROID_KEY_PASSWORD` and variable `POS_HUB_DOMAIN` before the first tag build.
- Print helper Task 6 (PC single-file build, Node SEA): done locally, 7 tests (126 in package). `build/build-sea.ts`, `sea-config.json`, `sign-windows.ps1`, CI jobs `build-linux` / `build-windows`. darwin-arm64 binary built and passes conformance here; linux/windows cross-built, not run; CI not yet run.
- Print helper Task 5 (Contract conformance suite): done, 18 tests, passes in-process and against a separate `dev` process; the Android app (Task 9) is accepted by the same suite on an emulator. `apps/print-helper/conformance/`, `.github/workflows/print-helper.yml`.
- Print helper Task 9 (Android raw printing, idempotency, emulator conformance): written, NOT compiled or run (no JDK/Gradle/Android SDK here); 38 JUnit tests written. `PrintRequests`, `RawPrinter`, `JobStore`, `PrintApi`, CI workflow `print-helper-android.yml` + `ci/run-conformance.sh`. Needs `./gradlew test` and one emulator run of the conformance suite where those exist.
- Print helper Task 4 (Print and printer-status endpoints, jobId idempotency): done, 17 tests (119 in package). `src/{jobs,print}.ts`, wired in `main.ts`; provisional record before send, `jobs.json` atomic.
- Print helper Task 8 (Android helper app, foreground service and loopback server): written, NOT compiled or run (no JDK/Gradle/Android SDK on this machine). `apps/print-helper-android/` with `Origins`, `HelperRouter`, `HelperServer`, `HelperService`, `MainActivity`, JUnit tests that read the shared `contract/cases/*.json`. Needs a first `gradle wrapper` + `./gradlew test` where Gradle exists.
- Print helper Task 3 (Config, loopback server, CORS and private-network preflight): done, 19 tests (102 in package). `src/{config,server,log,version,cli}.ts`; only hub origins reach the print endpoints from a browser. Handlers are injected (Task 4 supplies them).
- Print helper Task 2 (Helper contract): done, 81 tests. `contract/index.ts` (schemas, `isHubOrigin`, `isPrivateHost`) plus shared case tables in `contract/cases/` for the Android app.
- Print helper Task 1 (Scaffold `apps/print-helper`): done, 2 tests. Package created with package.json (version 0.1.0, type module, private, exports ./contract), tsconfig.json (strict, extends base), vitest.config.ts. Dependencies: zod, @pos-base/escpos-transport. Files created: src/main.ts (stub start() export), contract/index.ts (empty public API), test/smoke.test.ts (import tests). Typecheck clean, lint clean.
- Print helper Task 0 (provisional `packages/escpos-transport`, hub H10/H11 interface): done, 17 tests. Built here because the hub's version is not on this branch; the hub's version should win on merge if they differ.
- Print helper Task 12 (Setup-team runbook): `apps/print-helper/docs/install.md` created with Markdown runbook for setup-team members (not developers). Runbook matched exactly to the actual installer scripts: Windows (`powershell -ExecutionPolicy Bypass -File install.ps1`), Linux (`bash install.sh --binary ./pos-print-helper-linux-x64`), Android (prompt order and explanations from MainActivity); download section notes that scripts must be offered alongside binaries. Covers till setup, managed-Chrome policy, printer statuses, troubleshooting table (absent, blocked, outdated, faults), log locations. Reviewer step pending (Windows PC and Android tablet to follow instructions and fix gaps).
