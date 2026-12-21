# Release 1 — Print Helper (`apps/print-helper`, `apps/print-helper-android`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> Project rule: before any grep or raw file read, run `graphify query "<question>"` (and `graphify explain/path/section`); read raw files only for lines the graph located. After modifying code run `graphify update .`.

**Goal:** A small, rarely-changing program on every till device that lets the till PWA print sales invoices, slips and readings — and kick the cash drawer — straight to the store's network ESC/POS printer **when the store hub is down**, so a BIR sales invoice is still issued at the sale. One HTTP contract on `http://127.0.0.1:9123`, two packagings: a single-file Node program for PCs and a small Android app for Android tablets.

**Architecture:** The till renders bytes with core (`renderBytes(printDocFor(...))`) exactly as the hub would, and POSTs them to the helper on the loopback address. The helper only forwards bytes to `host:9100` and reports what happened; it never renders, stores sales or talks to the cloud. It is dormant while the hub is up (the till prints through the hub's queue). Requests are accepted only from the store hubs' HTTPS origins (CORS + local-network-access preflight), and each `jobId` prints at most once.

**Tech Stack:** PC helper — Node 22 LTS, TypeScript strict, `node:http` (no framework), zod, `@pos-base/escpos-transport` (shared with the hub), esbuild + Node Single Executable Applications (SEA), Vitest. Android helper — Kotlin 2, Android SDK 34 (min 26), NanoHTTPD, JUnit 5, Gradle; the HTTP contract and its conformance tests stay in TypeScript.

**Spec:** `docs/specs/2026-12-05-release-1-design.md` (reconciliation section wins); decisions `docs/decisions/2026-12-03-pos-foundations.md` rounds 3–4. Canonical types: `docs/plans/2026-12-05-r1-core.md`. Callers: till plan Task 15, hub plan Tasks 10–11, 23, 26, 27.

## Global Constraints

- **TypeScript where possible** (user chose "TypeScript everywhere", round 2): the contract, the PC helper, the shared transport and every conformance test are TypeScript. The only non-TypeScript code is the Android shell (Kotlin), because a background loopback server and raw sockets on Android need native code.
- The helper never changes bytes. It sends exactly the decoded `bytesBase64` to the printer; rendering lives only in `packages/core`.
- No sales data at rest: the helper keeps only the last 1,000 `{ jobId, status, at }` results (for idempotency) and a rotating log without document contents.
- Listens on `127.0.0.1` only (never `0.0.0.0`), port **9123**.
- CORS: only origins matching `^https://h-[a-z0-9]+\.hub\.<HUB_DOMAIN>$` (HUB_DOMAIN fixed at build time, U2) get `Access-Control-Allow-Origin`; preflights also return `Access-Control-Allow-Private-Network: true` (Chrome Private/Local Network Access). Any other origin → `403` with no CORS headers.
- Printers: raw TCP 9100 to the host/port the till sends, which come from the till's `MasterDataSnapshot.receiptPrinter`. Targets must be RFC 1918 addresses (or `.local` names) — public addresses are refused.
- Same idempotency and "never a silent second original" rule as the hub: a `jobId` seen before returns the stored result with `duplicate: true` and is not resent.
- Supported devices (decided round 4): Windows 10/11 x64 and Linux x64 PCs running Chrome/Edge; Android 8+ tablets running Chrome. No iPhone/iPad.
- **Documentation:** every task that changes files ends with "Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current".

## Decided

| Topic | Outcome |
|-------|---------|
| Hub-down printing | "**Small print helper on each till**" (round 3) — "a small program on PCs, a small app on Android; no iPhone/iPad tills" (round 4) |
| Language | "TypeScript everywhere" (round 2) → TypeScript except the Android shell |
| Tills reach the hub | "A real web address per hub" (round 3) → the helper trusts only `https://h-*.hub.<domain>` origins |
| Hub install/update | "Self-updating with automatic rollback" (round 3) → helper installers ship inside the signed hub bundle (hub Task 23) and the hub advertises `minHelperVersion` |

**Manager's call — packaging.** PCs: one self-contained executable built from the TypeScript helper with Node SEA (Windows x64 `.exe`, Linux x64 binary), started at logon (Windows Scheduled Task, Linux systemd user unit). Android: a small separate helper app (Kotlin foreground service exposing the same loopback HTTP contract), while the till itself stays the hub-served PWA in Chrome. *Reasoning: one HTTP contract and one till code path on every device, and Android tills keep auto-updating from the hub like PCs — wrapping the till in Capacitor would freeze till code inside an APK that must be reinstalled on every tablet for every release.*

**Manager's call — no auto-update of the helper in R1.** The helper is tiny and rarely changes; the till warns "Print helper needs updating" when `HelperHello.version < minHelperVersion` (hub `GET /v1/time`), and our setup team reinstalls from the hub's `/downloads` page. macOS is not built in R1 (PH restaurant PCs are Windows; Linux covers kiosk boxes).

## Review Focus

1. **A malicious web page on the till device tries to print or open the drawer.** Expect: any origin other than a hub origin gets `403` and no CORS headers, so the browser blocks the request; requests without an `Origin` header (local programs) are allowed only for `GET /v1/hello`. Pinned in Task 3.
2. **The till retries after a timeout while the first send is still running.** Expect: the second request with the same `jobId` waits for and returns the first result (`duplicate: true`); the printer receives one job. Pinned in Task 4.
3. **Printer drops the connection mid-job.** Expect: `status: 'uncertain'` (some bytes written), never auto-retried; the till asks the cashier and prints a REPRINT if needed. Pinned in Tasks 4 and 9.
4. **Android kills the helper in the background.** Expect: a foreground service with a persistent notification, restarted on boot and after the app is swiped away; the till sees `absent` within 60 s and queues instead of failing silently. Pinned in Task 10.
5. **Chrome blocks loopback requests (local-network-access permission).** Expect: the till's device check (till Task 15) triggers the permission prompt at setup; a denial shows "Allow local network access for printing" and is reported as `blocked`, not `absent`. Pinned in Task 11.

---

## Interfaces I provide — `@pos-base/print-helper/contract`

`apps/print-helper/contract/index.ts` (zod schemas + inferred types; imported by the till via `src/contracts.ts`, and by the conformance suite):

```ts
import type { PrinterFault } from '@pos-base/escpos-transport';
export const HELPER_PORT = 9123;
export const HELPER_API_VERSION = 1;

GET  /v1/hello            → HelperHello { name: 'pos-print-helper'; version: string /* semver */; apiVersion: 1; platform: 'windows' | 'linux' | 'android' }
POST /v1/print            body HelperPrintRequest { jobId: string /* UUIDv7 from the till */; printer: { host: string; port: number }; bytesBase64: string /* ≤ 256 KiB decoded */ }
                          → 200 HelperPrintResult { jobId: string; status: 'printed' | 'failed' | 'uncertain'; fault?: PrinterFault; duplicate: boolean }
                          → 400 { error: 'invalid_request' | 'printer_not_private' }   → 403 { error: 'origin_not_allowed' }
POST /v1/printer-status   body { printer: { host: string; port: number } } → 200 { ok: true } | { ok: false; fault: PrinterFault }
OPTIONS *                 → 204 with CORS + `Access-Control-Allow-Private-Network: true` for hub origins only
```

Status meanings: `printed` = all bytes written and the connection closed cleanly; `failed` = **no byte** reached the printer (safe to retry or queue); `uncertain` = some bytes were written before a fault (never retried automatically).

How the till discovers and uses the helper (till plan Task 15): it probes `GET http://127.0.0.1:9123/v1/hello` (1 s timeout) at boot, on entering standalone, and every 60 s → `present | absent | blocked | outdated`; it uses the helper only while the hub is unreachable; it renders bytes with core and sends the receipt printer from its cached master data.

## Interfaces I need

- **Core** (`@pos-base/core`): nothing at runtime. Tests use `renderBytes`, `printDocFor`, `sampleMaster` from `@pos-base/core/testing` to make realistic byte streams.
- **Hub** (`docs/plans/2026-12-05-r1-hub.md`): `packages/escpos-transport` — `sendRaw` (with `bytesWritten`), `queryStatus`, `PrinterFault`, and `test-support` `startPrinterSim`, `decodeEscPos` (hub Tasks 10–11). The hub release bundle ships the built helpers and `minHelperVersion` (hub Tasks 23, 27).
- **Till** (`docs/plans/2026-12-05-r1-till.md` Task 15): sends a fresh `jobId` per print attempt, reuses it only on transport retry; treats `uncertain` as "ask the cashier".
- **Cloud**: none.

## Compliance rules covered

| Rule | How the helper implements it | Source |
|---|---|---|
| Sales invoice issued at the time of sale (stand-alone operation) | Prints core's invoice bytes when the hub is down | `docs/manual/checklist/Image (192).jpg` Annex E #3; decision record rounds 3–4 |
| Discounts/refunds printed on the customer receipt | Forwards void/refund slips and SC/PWD invoices unchanged | `docs/manual/checklist/Image (193).jpg` #15 |
| Reprints marked "REPRINT"; no duplicate originals | `jobId` idempotency; `uncertain` never retried | decision record "Release 1 screens" |
| Training receipts clearly marked | Bytes carry core's "TRAINING — NOT A SALES INVOICE" banner; helper doesn't alter them | decision record round 3 |

---

## File Structure

```
apps/print-helper/
  package.json, tsconfig.json, vitest.config.ts
  contract/index.ts            zod schemas + types (exported as @pos-base/print-helper/contract)
  src/
    main.ts                    entry: config → server
    config.ts                  port, hub-domain pattern, data dir, log level
    server.ts                  node:http server, routing, CORS/LNA, body limits
    jobs.ts                    jobId idempotency store (in-memory + jobs.json)
    print.ts                   /v1/print and /v1/printer-status via escpos-transport
    log.ts                     rotating file log (no document contents)
  test/                        unit + server tests
  conformance/helper.conformance.ts   runs against any HELPER_URL (PC binary or Android via adb forward)
  build/
    build-sea.ts               esbuild bundle → Node SEA blob → pos-print-helper(.exe)
    sign-windows.ps1           Authenticode signing (CI secret)
  install/
    windows/install.ps1, uninstall.ps1
    linux/pos-print-helper.service (systemd user unit), install.sh, uninstall.sh
  docs/install.md              setup-team runbook
apps/print-helper-android/
  settings.gradle.kts, build.gradle.kts, app/build.gradle.kts
  app/src/main/AndroidManifest.xml
  app/src/main/kotlin/com/posbase/printhelper/
    HelperService.kt           foreground service, starts the HTTP server
    HelperServer.kt            NanoHTTPD routes mirroring the contract
    RawPrinter.kt              TCP 9100 send + DLE EOT status, bytesWritten tracking
    JobStore.kt                jobId idempotency (last 1,000, SharedPreferences/JSON file)
    Origins.kt                 hub-origin pattern check
    BootReceiver.kt            start on boot
    MainActivity.kt            status screen, battery-optimisation exemption prompt
  app/src/test/kotlin/...      JUnit tests
```

---

## Tasks

Cross-plan deps use the core plan's Build order prefixes (C = core, T = till, H = hub, K = cloud). Every task below that changes files ends with the step **"Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current."**

### Task 1 [haiku]: Scaffold `apps/print-helper`

**Files:** Create `apps/print-helper/{package.json,tsconfig.json,vitest.config.ts}`, `src/main.ts`, `contract/index.ts` (empty export), `test/smoke.test.ts`.
**Deps:** C1.
**Interfaces — Produces:** package `@pos-base/print-helper`, `exports` `{ "./contract": "./contract/index.ts" }`, scripts `dev`, `test`, `typecheck`, `build:sea`, `conformance`.

- [ ] Write failing test: `import('../contract/index.ts')` resolves and `src/main.ts` exports `start`.
- [ ] Run `pnpm --filter @pos-base/print-helper test` → FAIL.
- [ ] Add deps (zod, `@pos-base/escpos-transport`; dev: vitest, esbuild, postject), strict tsconfig extending the base.
- [ ] Run → PASS; typecheck clean. Commit `chore(print-helper): scaffold`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** package resolves from the till workspace.

### Task 2 [sonnet]: Helper contract `@pos-base/print-helper/contract`

**Files:** Create `contract/index.ts`, `test/contract.test.ts`.
**Deps:** Task 1, H10 (`PrinterFault` from `@pos-base/escpos-transport`).
**Produces:** `HELPER_PORT`, `HELPER_API_VERSION`, zod schemas + types `HelperHello`, `HelperPrintRequest`, `HelperPrintResult`, `PrinterStatusRequest`, `PrinterStatusResult`, `HelperError`; helper `isHubOrigin(origin: string, hubDomain: string): boolean`; `isPrivateHost(host: string): boolean` (RFC 1918, link-local, `.local`).

- [ ] Tests first: `HelperPrintRequest` rejects missing `jobId`, non-base64 bytes, port 0, decoded size > 256 KiB; `isHubOrigin('https://h-abc123.hub.example.ph', 'example.ph')` true; `http://` same host false; `https://evil.com` false; `https://h-abc.hub.example.ph.evil.com` false; `isPrivateHost('192.168.1.50')` true, `'8.8.8.8'` false, `'printer.local'` true.
- [ ] Implement. PASS. Commit `feat(print-helper): contract`. (Till Task 15 imports this; notify the orchestrator on any change.)
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** the till and the conformance suite use only these types.

### Task 3 [sonnet]: Config, loopback server, CORS and local-network-access preflight

**Files:** Create `src/{config,server,log}.ts`, `test/server.test.ts`.
**Deps:** Task 2.
**Produces:** `loadConfig(env): HelperConfig { port: 9123; hubDomain: string; dataDir: string; logLevel }` (`hubDomain` baked in at build, overridable by `POS_HELPER_HUB_DOMAIN` for tests; `dataDir` = `%LOCALAPPDATA%\pos-print-helper` / `~/.local/state/pos-print-helper`); `createServer(deps): http.Server` bound to `127.0.0.1`; `GET /v1/hello`; preflight `OPTIONS` handling; JSON body limit 400 KiB; unknown route → 404 JSON.

- [ ] Tests first (real server on an ephemeral port): `GET /v1/hello` returns `name`, `version` from `package.json`, `apiVersion: 1`, `platform`; preflight from a hub origin → 204 with `Access-Control-Allow-Origin` = that origin, `Access-Control-Allow-Methods: GET, POST`, `Access-Control-Allow-Headers: content-type`, `Access-Control-Allow-Private-Network: true`; preflight from `https://evil.com` → 403, no CORS headers (Review Focus 1); `POST /v1/print` without `Origin` → 403; server address is `127.0.0.1` (never `0.0.0.0`); 500 KiB body → 413; log lines never contain `bytesBase64`.
- [ ] Implement. PASS. Commit `feat(print-helper): loopback server with origin checks`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** only hub origins can reach the print endpoints from a browser.

### Task 4 [sonnet]: Print and printer-status endpoints with jobId idempotency

**Files:** Create `src/{jobs,print}.ts`, `test/print.test.ts`.
**Deps:** Task 3, H11 (`sendRaw` with `bytesWritten`, `queryStatus`, printer simulator).
**Produces:** `JobStore` (in-memory map + `jobs.json` in `dataDir`, last 1,000 entries, written atomically via temp file + rename; in-flight jobs tracked as promises); `POST /v1/print`: validate → refuse non-private host (`printer_not_private`) → if `jobId` known: return stored result (or await the in-flight promise) with `duplicate: true` → else `queryStatus` (fault before sending → `failed` + fault) → `sendRaw` → map `{ ok }` → `printed`, `{ ok: false, bytesWritten: 0 }` → `failed`, `bytesWritten > 0` → `uncertain`; store result. `POST /v1/printer-status` → `queryStatus`.

- [ ] Tests first (printer simulator from `@pos-base/escpos-transport/test-support`; bytes from core `renderBytes(printDocFor(sampleSale, ...))`): `ok` → `printed`, sim job bytes identical to the request; same `jobId` twice sequentially → one sim job, second `duplicate: true`; same `jobId` twice concurrently → one sim job (Review Focus 2); `refuse` → `failed` with `fault: 'offline'`; `paper_out` → `failed` with `fault: 'paper_out'` and zero bytes sent; `drop_mid_job` → `uncertain` (Review Focus 3); `blackhole` → `uncertain` after write timeout; restart the helper → a previously printed `jobId` still returns `duplicate: true` (read from `jobs.json`); `printer.host = '8.8.8.8'` → 400 `printer_not_private`; drawer-kick bytes decode as a `drawer` op.
- [ ] Implement. PASS. Commit `feat(print-helper): idempotent print endpoint`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** byte-identical output to the hub path for the same `PrintDoc`.

### Task 5 [sonnet]: Contract conformance suite (any helper, any platform)

**Files:** Create `conformance/helper.conformance.ts`, `conformance/README.md`; add script `"conformance": "vitest run conformance --env HELPER_URL"`.
**Deps:** Task 4.
**Produces:** a Vitest suite that runs against `HELPER_URL` (default `http://127.0.0.1:9123`) and a printer simulator it starts on the host (`PRINTER_HOST`/`PRINTER_PORT` overridable so an Android emulator can reach the host via `10.0.2.2`): hello shape, CORS allow/deny, private-network preflight header, print `ok`/`refuse`/`paper_out`/`drop_mid_job`, duplicate `jobId`, non-private host refusal, oversize body.

- [ ] Run it against the TS helper started in-process → PASS. Wire it into CI for the PC helper. Commit `test(print-helper): contract conformance suite`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** the same suite is the acceptance test for the Android app (Task 9).

### Task 6 [sonnet]: PC single-file build (Node SEA) for Windows and Linux

**Files:** Create `build/build-sea.ts`, `build/sea-config.json`, `build/sign-windows.ps1`, `test/build.test.ts`; CI job `.github/workflows/print-helper.yml`.
**Deps:** Task 4.
**Produces:** `pnpm --filter @pos-base/print-helper build:sea --target win-x64|linux-x64` → esbuild bundles `src/main.ts` + deps into one CommonJS file → `node --experimental-sea-config` blob → `postject` into a copy of the official Node 22 binary for that target → `dist/pos-print-helper-windows-x64.exe` / `dist/pos-print-helper-linux-x64`, plus `dist/manifest.json { version, files: [{ platform, file, sha256 }] }`. Windows binary Authenticode-signed in CI (certificate in CI secrets; unsigned locally). No native modules (pure `node:net`), so cross-building from Linux CI works.

- [ ] Tests first: `build.test.ts` builds the linux binary in CI, starts it with `POS_HELPER_HUB_DOMAIN=test.local`, and runs the Task 5 conformance suite against it; manifest sha256 matches the file; binary size < 120 MB.
- [ ] Implement; CI runs the Windows build on `windows-latest` and runs the conformance suite there too. PASS. Commit `build(print-helper): single-file PC binaries`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** both binaries pass conformance on their own OS in CI; hub Task 23 picks them up.

### Task 7 [sonnet]: PC installers — start at logon, uninstall

**Files:** Create `install/windows/{install.ps1,uninstall.ps1}`, `install/linux/{pos-print-helper.service,install.sh,uninstall.sh}`, `test/install.test.ts`.
**Deps:** Task 6.
**Produces:** Windows (no admin rights needed): copy the exe to `%LOCALAPPDATA%\pos-print-helper\`, register a Scheduled Task "POS Print Helper" at logon of the current user with restart-on-failure (3 × 1 min), start it now, and verify `GET /v1/hello` within 10 s. Linux: copy to `~/.local/bin/`, install the systemd user unit (`Restart=always`, `RestartSec=2`), `loginctl enable-linger`, `systemctl --user enable --now`, verify hello. Uninstall removes task/unit and binary, keeps logs. Both are idempotent.

- [ ] Tests first: Linux install/uninstall in an `ubuntu:24.04` container with systemd-user (or `--no-systemd` dry run asserting files); second install changes nothing; Windows: CI job on `windows-latest` runs install → hello → uninstall → no task left.
- [ ] Implement. PASS. Commit `feat(print-helper): PC installers`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** after a reboot the helper answers without anyone logging in twice.

### Task 8 [sonnet]: Android helper app — foreground service and loopback server

**Files:** Create `apps/print-helper-android/**` (Gradle project), `HelperService.kt`, `HelperServer.kt`, `Origins.kt`, `MainActivity.kt`, `AndroidManifest.xml`, JUnit tests `HelperServerTest.kt`, `OriginsTest.kt`.
**Deps:** Task 2 (contract is the spec; the Kotlin data classes mirror it field for field), Task 5.
**Produces:** a foreground service (`foregroundServiceType="specialUse"`, persistent notification "POS print helper is running") hosting NanoHTTPD on `127.0.0.1:9123` with `GET /v1/hello` (`platform: 'android'`), `OPTIONS` preflight and the same origin rules as Task 3; `MainActivity` shows status, version and a "Start" button; permissions `INTERNET`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`.

- [ ] Tests first (JUnit): `Origins.isHubOrigin` matches the same table as Task 2's TS test (the test table is generated from the TS test file into `app/src/test/resources/origins.json` by a Gradle task, so both languages assert identical cases); `/v1/hello` JSON shape; non-hub preflight → 403.
- [ ] Implement. PASS. Commit `feat(print-helper-android): foreground service and server`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** origin rules come from one shared case table.

### Task 9 [sonnet]: Android raw printing, idempotency, conformance on an emulator

**Files:** Create `RawPrinter.kt`, `JobStore.kt`; extend `HelperServer.kt`; JUnit `RawPrinterTest.kt`, `JobStoreTest.kt`; CI job running the TS conformance suite against an emulator.
**Deps:** Task 8.
**Produces:** `POST /v1/print` and `/v1/printer-status` with the same semantics as Task 4: private-host check, DLE EOT status query before sending, `Socket` with 3 s connect / 10 s write timeouts, `bytesWritten` tracking → `printed | failed | uncertain`; `JobStore` keeps the last 1,000 results in a JSON file (atomic replace) and joins concurrent requests for the same `jobId`.

- [ ] Tests first: JUnit against a `ServerSocket` fake for ok / refuse / drop-after-64-bytes / never-read; concurrent same `jobId` → one connection. CI: start an Android emulator (API 34), install the debug APK, `adb forward tcp:9123 tcp:9123`, run `pnpm --filter @pos-base/print-helper conformance` with `HELPER_URL=http://127.0.0.1:9123` and the printer simulator reachable at `10.0.2.2` → PASS.
- [ ] Implement. PASS. Commit `feat(print-helper-android): raw printing with idempotency`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** the Android app passes the same TypeScript conformance suite as the PC helper.

### Task 10 [sonnet]: Android start on boot, stay alive, signed release APK

**Files:** Create `BootReceiver.kt`; modify `AndroidManifest.xml`, `MainActivity.kt`, `app/build.gradle.kts`; instrumentation test `ServiceLifecycleTest.kt`; CI release job.
**Deps:** Task 9.
**Produces:** `BootReceiver` starts the service after boot; `START_STICKY` and restart when the task is removed; `MainActivity` asks once for "Ignore battery optimisations" and for notification permission, explaining why; release build `pos-print-helper.apk` (versionName = package version), signed with the release key from CI secrets, `minSdk 26`, `targetSdk 34`, R8 enabled; output added to `dist/manifest.json` (Task 6 format) for hub Task 23.

- [ ] Tests first (instrumentation on emulator): after an emulator reboot (`adb reboot`) the hello endpoint answers within 60 s without opening the app; swiping the activity away keeps the service answering (Review Focus 4); battery-optimisation prompt shown once.
- [ ] Implement. PASS. Commit `feat(print-helper-android): boot start and release build`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** signed APK in CI artifacts with sha256 in the manifest.

### Task 11 [sonnet]: Till ↔ real helper end-to-end (hub down)

**Files:** Create `apps/till/e2e/helper-real.spec.ts` (owned here, runs in the till's Playwright project), `apps/print-helper/test-support/start-helper.ts`.
**Deps:** Tasks 4, 6; till T15, T22, T23; core C19–C22.
**Scenario** (Chromium; fake hub from till Task 5; real PC helper binary; printer simulator):
- [ ] Tests: pair the till against the fake hub; device check finds the helper (`present`); stop the fake hub; cash sale → sim receives one invoice whose decoded text contains `SALES INVOICE` and a drawer op, byte-identical to `renderBytes(printDocFor(event))`; SC/PWD sale prints the holder block; switch sim to `drop_mid_job` → till shows "Did the invoice print?" → "No" → sim receives a `REPRINT` invoice, journal has `document.reprinted` and two `print.result` events; training sale prints `TRAINING - NOT A SALES INVOICE` twice and no drawer op; helper stopped → next sale is queued and prints through the hub after it returns; a page served from `https://evil.test` cannot print (CORS failure observed); with Chromium's local-network-access permission denied (launch flag/policy), the till reports `blocked` with the "Allow local network access for printing" message (Review Focus 5).
- [ ] PASS. Commit `test(print-helper): till to helper end-to-end`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** a sale made with the hub down produces a printed sales invoice through the real helper.

### Task 12 [haiku]: Setup-team runbook

**Files:** Create `apps/print-helper/docs/install.md`; link it from `apps/hub/docs/hub-install.md` (hub Task 24).
**Deps:** Tasks 7, 10.
Content: where to download (hub page `/downloads`), Windows install (run `install.ps1`, check the hello endpoint at `http://127.0.0.1:9123/v1/hello`), Linux install, Android install (allow install from the hub page once, open the app, allow notifications and "ignore battery optimisations", lock the app in recents where the vendor needs it), then on the till: open the hub address in Chrome, pair, run the device check, accept the "local network access" prompt, press "Test print through helper"; managed-Chrome policy alternative for many devices (`LocalNetworkAccessAllowedForUrls` with the hub origin); iPhone/iPad not supported; troubleshooting table (`absent`, `blocked`, `outdated`, printer faults).

- [ ] Write the runbook; have a reviewer follow it on one Windows PC and one Android tablet and fix gaps. Commit `docs(print-helper): setup runbook`.
- [ ] Log the change in docs/CHANGELOG.md (newest first) and keep docs/PROGRESS.md current.

**Acceptance:** a setup-team member can install and verify the helper from the runbook alone.

---

## Task count

12 tasks: **10 [sonnet]**, **2 [haiku]** (Tasks 1, 12).

## Order and parallelism

1 → 2 (needs H10) → 3 → 4 (needs H11) → {5, 8 in parallel} → {6, 9} → {7, 10} → {11 (needs till T15, T22, T23), 12}. Hub Task 23 consumes the outputs of Tasks 6 and 10; hub Task 26 runs the Task 4 helper in its LAN e2e.
