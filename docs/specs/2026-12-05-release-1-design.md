# Release 1 design — compliance-first POS

Source of truth for decisions: `docs/decisions/2026-12-03-pos-foundations.md`.
Domain sources: `docs/manual/` via the graphify graph (`graphify query/explain/section`).

## Goal

The smallest POS that a Philippine restaurant can use for real sales and submit for
BIR accreditation: sell, take payment, issue sales invoices, apply SC/PWD, void/refund,
run X/Z readings, keep the electronic journal — working offline at the till.

Out of release 1 (later releases): tables and floor plan, kitchen printing, modifiers,
split bills (R2); promotions, happy hour, membership (R3); stock, recipes, full reports,
head office (R4). Never: Changi Rewards, airport customer-info flow, FX rates.

## Architecture (decided)

- **Till** — offline web app (React + TypeScript, installable PWA). Writes every
  transaction to its own local store first (IndexedDB), then forwards to the hub.
- **Store hub** — fanless mini PC running Node.js + TypeScript. Serves the till app
  on the LAN, holds the store database (SQLite), drives network ESC/POS printers and
  the cash drawer, syncs to the cloud.
- **Hub failure** — tills keep selling standalone and merge back when the hub returns.
- **Cloud** — Supabase (Postgres, auth, row-level security). One system, many
  businesses (tenants); each business has stores, each store has a hub and tills.
- **Language** — TypeScript everywhere; tax, pricing and receipt logic lives once in a
  shared package.

## Orchestrator's calls (not on the board; change freely if a manager finds a reason)

- Monorepo with pnpm workspaces:
  - `packages/core` — pure domain logic, no I/O: money (integer centavos), tax engine,
    SC/PWD, invoice model, journal entries, X/Z reading maths, ESC/POS receipt layout
    (bytes from a receipt model). Exhaustively unit-tested.
  - `apps/till` — React PWA (Vite).
  - `apps/hub` — Node service (Fastify + better-sqlite3).
  - `apps/backoffice` — minimal web admin for release 1 setup (business/BIR details,
    stores, tills, PLUs, price levels, sales categories, users/PINs).
  - `supabase/` — migrations, RLS policies, seed.
- Vitest for tests, strict TypeScript, ESLint + Prettier.
- **Invoice numbering is per till.** BIR registers each terminal (MIN) with its own
  serial series, so tills never share a counter. This also makes standalone mode safe.
- **Sync is append-only.** Tills emit immutable events (sale completed, void, refund,
  reading); the hub and cloud store them idempotently by event id. Master data (PLUs,
  prices, users) flows cloud → hub → tills.
- Readings and the accumulated grand total are computed from the journal, never kept as
  a separately editable number.

## Open items for managers to surface (do not guess — return 3 options)

- Receipt printing while the hub is down: a browser can't open raw TCP to a printer.
- Anything in the BIR checklist that conflicts with the decisions above.

## Cross-plan reconciliation (orchestrator, 2026-12-05)

The four plans in `docs/plans/2026-12-05-r1-*.md` were written in parallel. Where they differ,
this section wins; plans get updated to match before building.

- **Journal event envelope** — owned by `packages/core`. Fields: `eventId` (UUIDv7, made by the
  till), `seq` (per till, starts at 1, counts every event type, gapless, never resets; the hub's
  `tillSeq` and the cloud's `seq` are this field), `prevHash`/`hash` chain per till, business date
  (Asia/Manila), training flag, schema version, payload. Hub and cloud store idempotently by
  `eventId` with `(tillId, seq)` unique.
- **Event kinds** — core's list is canonical; the till plan's 10 kinds must map onto it.
- **PIN hashing** — PBKDF2-SHA256 via WebCrypto (fast offline on low-end tablets, no extra
  library), fixed self-describing format `pbkdf2-sha256$<iterations>$<salt>$<hash>`. Replaces
  the cloud plan's bcryptjs.
- **Till pairing / identity** — per-till pairing code issued from backoffice (till plan D4 and
  cloud plan agree); not put on the board.
- **Reset counter** — print both the Z counter and the grand-total reset count (core plan D2);
  not put on the board.
- **Retention** — the cloud never deletes journal rows; minimum stated period is the BIR's.
- **Tokens** — `packages/daylight/tokens.css` shared by till and backoffice.
- **Hub API contract** — types live in `apps/hub/contract` (exported as `@pos-base/hub/contract`);
  domain types are re-exported from core, never redefined.
