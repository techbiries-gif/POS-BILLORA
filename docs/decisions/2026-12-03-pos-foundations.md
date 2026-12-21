# POS foundations — decision record

Round 1, decided 2026-12-03 on the decision board
(https://claude.ai/artifact/8BjNbhVrGXKUyYi83jaJ6W). Append new entries; don't rewrite these.

| Decision | Picked | User feedback |
|----------|--------|---------------|
| Who is the first version for? | **A product for many Philippine outlets** (recommended) | — |
| ↳ Which outlets first? | **Restaurants (dine-in + take-out)** (recommended) | — |
| ↳ How are client businesses kept apart? | **One cloud system, many businesses** (recommended) | — |
| Which tax rules does it follow? | **Philippines first, taxes as settings** (recommended) | — (a cut-off comment was saved by a board bug; user said to disregard it) |
| ↳ How are SC/PWD amounts rounded? | **Truncate like the handwritten note** (892.85 → due 714.28) | — |
| When does BIR accreditation work happen? | **Build to the checklist from day one** (recommended) | — |
| What do cashiers run it on? | **Web app that works offline** (recommended) | — |
| ↳ What keeps working offline? | **Everything at the till**, synced later (recommended) | — |
| ↳ How does it talk to printers and drawers? | **Network printers (ESC/POS over LAN)** via a local service (recommended) | — |
| What does the first release include? | **Everything except the Changi-only parts** | — |
| How is the sales screen laid out? | **Search + keypad first** | — |

## Notes

- Rounding: truncation was picked over the recommended round-half-up. Confirm with the BIR
  accreditation consultant before receipts are finalised; changing it later only touches the
  tax settings.
- Scope: full Raptor feature set minus Changi Rewards, the airport customer-info flow and FX
  rates. This is the largest option, so the build will be split into milestones (next round).

## Round 2 — decided 2026-12-04

| Decision | Picked | User feedback |
|----------|--------|---------------|
| How do the tills, printers and cloud fit together? | **A store hub** (recommended) | — |
| ↳ What is the hub? | **Fanless mini PC** (N100-class, SSD) (recommended) | — |
| ↳ What happens if the hub dies mid-service? | **Tills fall back to standalone**, merge when the hub returns (recommended) | — |
| Which programming language? | **TypeScript everywhere** (React till, Node hub, shared tax/pricing code) (recommended) | — |
| Where does the cloud part run? | **Supabase** (hosted Postgres) (recommended) | — |
| How is the feature set split into releases? | **Compliance first** (recommended) | — |
| Which visual style for the sales screen? | **Daylight** (recommended) | — |

### Notes

- Hub failover means each till needs its own receipt series so standalone sales never collide.
- Release order: 1 selling, payments, receipts, SC/PWD, voids, X/Z readings, journal ·
  2 tables, kitchen printing, modifiers, split bills · 3 promotions, happy hour, membership ·
  4 stock, recipes, full reports, head office.
- Night service (dark) can come later as an optional mode on top of Daylight.

## Release 1 screens — orchestrator's recommendations, 2026-12-05

The user chose to skip a board round for these and take the recommended options
("go with your recommended"). Revisit on the board if any proves wrong in use.

| Decision | Call |
|----------|------|
| Printed receipt | 80 mm thermal, BIR layout: business header (registered name, TIN, address, MIN, serial no., PTU and accreditation nos.), "SALES INVOICE" title per EOPT Act, line items, VATable / VAT-exempt / zero-rated / VAT breakdown, SC/PWD block (name, ID no., TIN, signature line), supplier footer. Reprints marked "REPRINT". |
| SC/PWD discount steps | One "SC/PWD" key on the payment screen → pick SC or PWD → enter ID no. and name (TIN optional) → choose who it covers: whole bill (solo diner) or a per-head share for group meals (bill ÷ diners × number of SC/PWD). VAT removed first, then 20 % off, amounts truncated per round 1. |
| Void and refund steps | Line void before payment: reason required; needs a supervisor PIN once the item has been sent to the kitchen. Void after payment and refunds: supervisor PIN, reason, prints a void/refund slip, logged in the journal and counted on the readings. |
| X and Z readings | X reading any time per till/shift (no reset). Z reading once per business day per till: prints, stores in the journal, increments the reset counter and carries the non-resettable accumulated grand total. A till can't sell into a new business day until the previous Z is done. |

## Round 3 — decided 2026-12-06

| Decision | Picked | User feedback |
|----------|--------|---------------|
| How do receipts print when the store hub is down? | **Small print helper on each till** (not the recommended option) | "but does this work with mobile?" — answered below; follow-up is round 4 |
| How do tills connect securely to the hub? | **A real web address per hub** with a self-renewing certificate (recommended) | — |
| How is the hub software installed and updated? | **Self-updating with automatic rollback** (recommended) | — |
| With truncation, how is VAT worked out? | **VAT = total − VATable** (₱1,000 → VATable 892.85, VAT 107.15) (recommended) | — |
| Is a service charge in release 1? | **% per sales category, before VAT, not on the SC/PWD share** (recommended) | — |
| How are void and refund slips numbered? | **Own series per till** (recommended) | — |
| When does a business day end? | **Fixed cut-off time per store** (recommended) | — |
| Is there a training mode in release 1? | **Training mode, clearly marked** "TRAINING — NOT A SALES INVOICE" (recommended) | — |
| How does a new restaurant get onto the system? | **Set up by our team, owner invited** (recommended) | — |
| Can prices differ between stores? | **Same menu and prices for all stores** (recommended) | — |
| How does each hub prove who it is to the cloud? | **Each hub has its own login**, limited to its store (recommended) | — |

### Notes

- Mobile question: the print helper runs on PCs and can be packaged as a small Android app,
  but iPhone and iPad don't allow it. Round 4 asks which devices must work as tills; if
  iPhone/iPad are needed, hub-down printing switches to web-print printers.

## Round 4 — decided 2026-12-07

| Decision | Picked | User feedback |
|----------|--------|---------------|
| Which devices should be able to act as a till? | **PCs and Android tablets** — keep the print helper (a small program on PCs, a small app on Android); no iPhone/iPad tills (not the recommended option) | — |

## Round 5 — decided 2026-12-07

| Decision | Picked | User feedback |
|----------|--------|---------------|
| Is the service charge itself charged 12 % VAT? | **Yes, VAT on the service charge** — set by the orchestrator from the user's instruction (no option ticked) | "let's base everything on the manual so it will be legal." |
| Who hosts the web addresses for the store hubs? | **Cloudflare** (recommended) | — (domain not given yet) |

### Notes

- **Standing rule from the user: base everything on the manual so it is legal.** Where
  `docs/manual/` settles a question, follow it. The Philippine documents (BIR checklist,
  permit notes) win over the Raptor spec, which is Singaporean; where both are silent,
  follow the Raptor spec's behaviour and flag the point for the BIR consultant.
- Service charge: the Philippine documents don't mention it. The Raptor spec's only example
  (FO29.1/FO29.2, `docs/manual/general/Image (71).jpg` and `(72).jpg`) taxes the service
  charge as part of the bill ("Inc. 7% GST" on a total that includes "Inc. 10% Service
  Charge"), so VAT applies to it. This also matches how BIR treats service charges as gross
  receipts. Confirm with the BIR consultant.
- DNS: the hub domain (e.g. `yourbrand.ph`) is still needed from the user; the build uses a
  configurable placeholder until then.

## Round 7 — decided 2026-12-09

Questions found by the release 1 whole-system test. All four picked the recommended option.

| Decision | Picked | User feedback |
|----------|--------|---------------|
| How is "Drawer opens" counted on the X and Z readings? | **Till journals every drawer open** (recommended): each cash sale, cash void, cash refund and "No sale" writes a `drawer.opened` entry; the reading counts them | — |
| What does a till do when the hub stops recognising it? | **Block and ask to re-pair** (recommended): full-screen message stops selling until a new pairing code is entered; unsent sales are kept and sent after pairing | — |
| How do we stop printers being set up with an address the print helper can't reach? | **Back office refuses it** (recommended): the printer form only accepts local-network addresses and says why | — |
| Can Macs and Chromebooks be used as tills? | **Not in release 1** (recommended): still refused as tills; they can run the back office | — |

**Round 7 #2 — re-pair safety rules (manager, 2026-12-09).** The till's journal is a per-till hash chain with
the MIN on every receipt, so unsent events can only ever be accepted by the hub under the same till id and only
if the hub's chain for that till is a prefix of the till's. Therefore: (1) re-pair is for the same till only;
the till never re-sequences, re-signs or re-labels events. (2) The re-pair request carries the till's `(seq,
hash)` list from the last hub-acknowledged event to its last seq, and the hub checks it BEFORE it consumes the
code or revokes any other token of that till: a code for another till -> `pairing_code_wrong_till` (403); a
chain that is not a continuation -> `journal_mismatch` (409, "call support"). Neither burns the code or counts
as a failed attempt. (3) A removed (inactive) till cannot be given a code in the back office, so a removed till
with unsent sales is recovered only by reactivating it (open point). (4) The block is a persisted flag set by
any authenticated hub refusal; the outbox stops retrying but keeps every row. (5) At most 5000 unsent records
can be re-paired from the screen; beyond that the till says to call support.

## Round 8 — decided 2026-12-10

Questions found while building round 7. All three picked the recommended option.

| Decision | Picked | User feedback |
|----------|--------|---------------|
| How are a removed till's unsent sales recovered? | **"Retire till" waits for its sales** (recommended): removing a till shows how many of its sales the hub hasn't received; it stays "retiring" (re-pairable, no new sales) until they arrive, then retires | — |
| Should cashiers be able to open the drawer without a sale ("No sale")? | **Yes, supervisor PIN and reason** (recommended): a "No sale" key opens the drawer after a supervisor PIN and a reason (change, count, other); journaled and counted on the readings | — |
| How many unsent records can a till carry through re-pairing? | **Keep the 5,000 cap** (recommended): above it the re-pair screen says to call support | — |

**Round 8 #1 — retiring a till, safety rules (manager, 2026-12-10).**
1. Every status change goes through an RPC and writes an append-only audit row; API roles cannot update the status.
2. A till retires automatically only on proof: the cloud holds its terminal `till.retired` event and every seq
   before it. A "last reported head" is never used to retire a till, because it can be stale (offline sales after
   the report).
3. The hub never refuses a chained event from a retiring till. "No new sales" and "no new shifts" are enforced
   by the till.
4. Nothing may follow `till.retired` (core, hub and cloud all refuse it).
5. The support override (dead or stolen till) is platform-admin only, needs a reason of at least 10
   characters and is audited. It can be undone by a platform admin while the till has not sealed its journal.
6. Owners can cancel a retire until the till seals.

### Notes

- Orchestrator's calls (2026-12-09): the printer field is labelled "Printer address"; the re-pair
  wrong-code message stays "This code is for a different till — ask for a code for this till in
  the back office".
- Orchestrator's calls (2026-12-10, round 8 follow-ups):
  1. Lost reply on the final `till.retired` event: the hub's 409 `till_retired` now carries its stored
     `head` (seq and hash of that till's `till.retired`). A sealed till whose own `till.retired` has the same
     seq and hash treats it as delivered (outbox rows removed, retired block shown). Anything else (different
     head, or no head) keeps the rows and shows the "call support" error.
  2. An uncertain hub print job for a "No sale" slip is closed by the existing supervisor resolve endpoint
     with a new outcome `not_printed` (job becomes `failed`; no reprint, no drawer kick; same supervisor PIN
     check). The till sends it when the cashier answers that the slip did not print. Nothing is journaled.
  3. "Keep till" pressed just as the till seals: no grace period. The cloud's `till_sealed` error shows
     "This till has already finished retiring and can't be kept. Set up a new till instead."
  - Accepted: the up-to-5-minute delay before a till learns it is retiring. Sales made in that window are
    still sent to the hub, so none are lost.
  - Unchanged: whether the unsent "NO SALE" slip needs a number stays on the BIR consultant list.

## Round 9 — decided 2026-12-10

| Decision | Picked | User feedback |
|----------|--------|---------------|
| Can an owner finish retiring a till that never sent anything? | **Owner can, if it never sent a record** (recommended): "Finish retiring" appears for the owner only when the cloud holds no records from that till and it was never paired; audited like any status change | — |

### Notes

- Orchestrator's call: both conditions are required (no records in the cloud **and** never
  paired), so a till that was paired but has been offline since day one still waits for its
  sales or the support override.
- Build note (2026-12-11): the cloud cannot see pairings or hub tokens, so "never paired" is implemented as
  "no pairing code was ever issued for the till" (permanent marker `tills.pairing_code_first_issued_at`),
  or the hub ever reported seeing it. A till that was issued a code but never used it still needs the
  support override. Retiring a till for good deletes its pairing code.

## Pre-merge review fixes — 2026-12-11

- Cloud hash verification lives in SQL (`app.canonical_json` / `app.event_hash` inside `hub_push_events`), not in
  an Edge Function: the hub calls the RPC directly through PostgREST (`apps/hub/src/cloud/supabase.ts`), so an
  Edge Function check would be bypassable, and the cloud copy is the BIR audit copy. Numbers the SQL cannot
  print exactly as JavaScript does (integers beyond 2^53, decimals over 15 significant digits or below 1e-6)
  are rejected as `invalid` rather than risking an unverifiable hash; core only emits centavo integers and
  short decimals. The gap-fill rule (a stored seq+1 must point back at the arriving event) is also enforced.
- Orchestrator's calls for the pre-merge review (2026-12-11): refunds use a snapshot frozen on the invoice; the till
  never prints through the helper once a hub request may have arrived; readings window by journal position and a Z
  is refused while the clock is behind; the hub drops a late drawer kick (30 s, shared constant); a fresh pair of a
  till still in use is refused (`till_in_use`) and a dead device is replaced by retiring the till and setting up a
  new one; the cloud verifies event hashes.
- X/Z totals, from the manual: the BIR checklist (`docs/manual/checklist/Image (192)`-`(194)`) only asks for a
  "non-resettable accumulating grand total" and a report of "daily sales and the accumulated grand total"; it does
  not define them. The two Philippine Z-reports in `docs/manual/permits/Image (13).jpg` and `(14).jpg` settle it:
  Vatable Sales + VAT (12%) + Non-VAT = Total Net Sales after the refund (157,899.20 + 18,947.80 + 17,079.00 =
  193,926.00), and New Grand Total = Old Grand Total + Gross Sales (292,991,896.60 + 207,938.00 =
  293,199,834.60). So the VAT lines now net voids and refunds; the grand total keeps adding gross sales.

## Second pre-merge review fixes — 2026-12-11

Orchestrator's calls (all eight findings verified):

- Printing: the till uses the print helper for an original only when connectivity already said standalone before
  the first attempt. Any failed hub POST may have reached the hub (a browser reports a reset after send like a
  refusal), so the till polls the job to the deadline and then asks "Did … print?"; on "No" it prints a REPRINT
  copy, without the drawer kick, straight through the helper (queued if the helper is absent or fails).
- Selling after the Z: refused (outside training) for any sale or new shift whose business date is on or before
  the last Z, until the configured business-day cut-off. The manual is silent; the point is on the BIR consultant
  list.
- The cloud keys `z_readings` on the reading's own business date (the day the Z closes), not the event's date.
- Printed and displayed times are Asia/Manila (fixed UTC+08:00), whatever the timestamp's offset.
- The hub reports whether the drawer kick was actually sent (`kicked` on the print job status) and the till journals
  `drawer.opened` only on that (or, on the helper path, because it sent the kick itself); the till's deadline starts
  before the first POST.
- Every printed rate label (service charge, VAT, SC/PWD) comes from the invoice's own frozen snapshot, renamed
  `refundBasis` -> `pricingBasis`.
- The Z re-reads the journal after the supervisor PIN.
- Hub SQLite migrations are additive only (expand only): new tables, new nullable or defaulted columns, new indexes
  and triggers; never DROP, RENAME, a table rebuild, row deletes or a NOT NULL column without a DEFAULT. The updater
  may roll back to the previous version after the new one has migrated the DB, so the previous version must run on
  the newer schema. Enforced by `apps/hub/test/migrations-additive.test.ts`. On rollback the updater stops the
  service, then restores the pre-swap snapshot only if the new version accepted no events (journal count and max
  hub_seq unchanged); otherwise it keeps the newer DB and raises `update_rollback_db_kept`.

Third review (orchestrator's call): when the cashier confirms "Yes, it printed" and the hub cannot prove the kick,
the till journals `drawer.opened` with `evidence: 'cashier'` (sales and no-sales; the helper's uncertain case too)
rather than none, so the Z "Drawer opens" count is not one short and the open is traceable to who vouched for it
(EJ shows "(cashier)"). A hub that readably says it did not kick is proof of no open: a pending no-sale then
reports "drawer didn't open" and journals nothing. The hub's `kicked` is true only when the whole write went out.
