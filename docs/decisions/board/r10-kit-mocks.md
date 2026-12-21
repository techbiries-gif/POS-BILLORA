# Mock briefs: release 2, kitchen printing and modifiers (`r10-kit.json`)

Five decisions are visual: `r2-kit-changes`, `r2-kit-ticket`, `r2-kit-courses`,
`r2-kit-mod-tax` and `r2-kit-mod-screen`. Each option needs its own mock, so there are 15 in all. In
`r10-kit.json` every `mock` is still `null`. Draw each mock to the brief below, then put it in the
option's `mock` field as `{width, height, html, css, caption}`. The rules are in `board-format.md`:
static HTML and CSS only, no scripts, inline SVG only, and only the fonts Public Sans, Bricolage
Grotesque and JetBrains Mono.

## Shared rules

### Two device sizes

- **80 mm paper (kitchen tickets and the BIR invoice): 576 px wide.** Height is whatever the
  content needs, usually 700 to 1400 px. The paper is white (#FFFFFF) with black ink (#111). Draw
  it as a thermal printout:
  - JetBrains Mono, 48 columns at 12 px per column;
  - normal text 20 px;
  - "double size" is 2× width and 2× height, 40 px, and only fits 24 columns;
  - dashed separators made of `-` characters;
  - a torn or cut edge at the bottom.
  - For pictures of an **impact** printer (42 columns, red second colour), red is #C0161B.
- **Till screen: 1280×800.** Use the Daylight style:
  - background #F4F6F5, panels #FFFFFF, ink #17201C, muted #5E6B65, lines #DCE3E0;
  - accent #11705A (primary action, selected) with soft #DDF0E9;
  - amber #B86A00 / #FCEBD2 for required or missing choices;
  - danger #B3261E;
  - Public Sans for UI text and JetBrains Mono for codes;
  - `font-variant-numeric: tabular-nums` on all money;
  - touch targets at least 56 px tall.

### Shared content (use exactly)

- **Store:** "Casa Valenzuela Grill" (registered name "Casa Valenzuela Grill Inc.").
- **Tills:** till POS-01, server and cashier Ana R., supervisor Marco D.
- **Date:** 11 Dec 2026.
- **Ticket numbers:** the till's number, a dash, then a daily count: `1-042` is till 1's 42nd kitchen
  send today. They are never invoice numbers.
- **Kitchen tickets:**
  - show no prices;
  - end with the small line "KITCHEN ORDER — NOT AN OFFICIAL RECEIPT";
  - show the station name (GRILL, BAR, PASS) top right in inverse, white on black.

## r2-kit-changes: what prints on add, void and move (576 px tickets)

Story, used in all three options:

- **12:41 PM**, ticket 1-042 to GRILL, Table 12, 4 guests:
  - 1 Sizzling Sisig, with "› Spice: Medium" and "› + Egg on top"
  - 1 Crispy Pata, with the note "Extra crispy, sauce on the side"
  - 1 US Ribeye Steak 300g, with "› MEDIUM RARE", "› Side: Mashed potato" and "› + Mushroom gravy"
- **12:58 PM**, 1-043: 2 Garlic Rice added for GRILL.
- **1:05 PM**, 1-044: the Crispy Pata is voided. Reason "Customer changed order", voided by Ana R.,
  approved by Marco D.
- **1:12 PM:** the table moves from Table 12 to Table 7.

The original ticket 1-042 does not need to be drawn. Show the later tickets in order, side by side
or stacked, in one mock about 1180 px wide. Caption each with its time.

- **A — Change tickets only.** Three short tickets, all for GRILL:
  1. **ADD.** "ADD" in double size, "Table 12 · 1-043 · 12:58 PM", then "2  Garlic Rice".
  2. **VOID.** A full-width black band with white double-size "VOID", then "Table 12 · 1-044 ·
     1:05 PM". Next "1  Crispy Pata" in double size, struck through, then "Reason: Customer changed
     order" and "By Ana R. · OK Marco D.".
  3. **MOVED.** "MOVED" in double size, "Table 12 → Table 7" in double size and "1:12 PM". Then
     "Still cooking here:" with the lines "1 Sizzling Sisig", "1 US Ribeye Steak 300g" and "2 Garlic
     Rice".

  Add a small inset showing the VOID ticket on a 42-column impact printer: the band becomes a red
  line "*** VOID ***", the item is printed in red, and the rest is black.
- **B — Reprint the whole order.** Two full GRILL tickets.
  1. 12:58 PM, "UPDATED · 1-043":
     - Sizzling Sisig, with its choices;
     - Crispy Pata, with its note;
     - US Ribeye Steak 300g, with its choices;
     - "NEW  2 Garlic Rice", with NEW in inverse.
  2. 1:05 PM, "UPDATED · 1-044":
     - Sizzling Sisig;
     - "~~1 Crispy Pata~~  VOID — Customer changed order";
     - US Ribeye Steak 300g;
     - 2 Garlic Rice.

  Then the same full list again at 1:12 PM, headed "Table 7 (was Table 12)". The point to show is
  how long and repetitive the tickets get.
- **C — Add and void, no move slip.** The same ADD and VOID tickets as A, with no MOVED ticket. In
  its place, a pale grey dashed box with the muted caption "1:12 PM — table moved to Table 7:
  nothing prints. The runner learns it from the till." Then show what the next ticket would look
  like at 1:20 PM: "ADD · Table 7 · 1-045 · 1 Leche Flan", which goes to BAR, not GRILL.

## r2-kit-ticket: what a kitchen ticket looks like (576 px)

Show the same send in every option: ticket 1-042, Table 12, 4 guests, dine in, sent 12:41 PM by Ana
R. on POS-01.

- To GRILL: the same three items as the story in r2-kit-changes.
- To BAR: "2 Calamansi Juice", with the note on one of them: "1 × Less sugar". Then "2 San Miguel
  Pale Pilsen".

Draw the GRILL ticket and the BAR ticket next to each other (about 1180 px wide in total).

- **A — Big and clear, one ticket per station.**
  - At the top:
    - the station band (GRILL);
    - "TABLE 12" in double size;
    - "1-042" in double size on the right;
    - "Dine in · 4 guests" below.
  - Item lines are double height but normal width, with the quantity in a fixed 3-column gutter.
  - Choices are indented under the item with "›". Doneness is in capitals, and paid add-ons show
    "+" with no price.
  - Notes sit in a box drawn with `+--+` characters.
  - At the bottom: "Sent 12:41 PM · Ana R. · POS-01" and the footer line.
- **B — Compact, like Raptor (page 23).**
  - Normal 20 px text only: "dine in" / "TABLE: 12" / dashes / items with choices prefixed "**" /
    dashes / "Covers: 4" / "Cashier POS-01  OP: Ana R." / "11/12/2026 12:41" / "1-042".
  - It should look faithful and tidy, but clearly harder to read from a distance.
- **C — One slip per item.**
  - GRILL prints three short slips, separated by a dashed cut mark with a scissors glyph.
  - Each slip carries:
    - "TABLE 12 · 1-042" in double size;
    - the one item in double size, with its choices and notes;
    - "1 of 3" (2 of 3, 3 of 3);
    - "12:41 PM · Ana R.".
  - BAR prints two slips the same way.

## r2-kit-courses: courses and fire (576 px)

Story: Table 5, 6 guests, till POS-02 (ticket numbers 2-0xx), server Jun P., all to GRILL.

- Course 1 (starters):
  - 2 Lumpiang Shanghai
  - 1 Calamares
- Course 2 (mains):
  - 1 Kare-Kare
  - 1 Crispy Pata
  - 3 Garlic Rice

The order is first sent at 7:10 PM. The mains go to the kitchen at 7:32 PM.

- **A — No courses; hold and send later.**
  1. Ticket 2-017 at 7:10 PM lists only the starters. Below it, a small muted caption outside the
     ticket: "Mains marked Hold on the till."
  2. Ticket 2-018 at 7:32 PM is an ordinary ADD ticket with the three mains.
- **B — Course sections, with a fire slip.**
  1. Ticket 2-017 at 7:10 PM lists both courses:
     - a heading band "COURSE 1 · NOW" over the starters;
     - a heading band "COURSE 2 · HOLD — WAIT FOR FIRE" over the mains, drawn as a dashed band;
     - the mains in normal weight.
  2. Then a short slip at 7:32 PM: "FIRE" in double size, then "Table 5 · Course 2" in double size,
     then "Kare-Kare, Crispy Pata, 3 Garlic Rice" in small type and "2-017".
- **C — Held courses print only when fired.**
  1. Ticket 2-017 at 7:10 PM is headed "COURSE 1" and lists only the starters.
  2. Ticket 2-018 at 7:32 PM is headed "COURSE 2 · FIRED 7:32 PM" in double size and lists the
     mains.

## r2-kit-mod-tax: paid add-ons on the BIR sales invoice (576 px)

Draw the 80 mm BIR sales invoice in the release 1 layout.

### Header (the same in every option)

- "Casa Valenzuela Grill Inc." with "Casa Valenzuela Grill" beneath it
- "123 MacArthur Hwy, Malinta, Valenzuela City"
- "VAT REG TIN 123-456-789-00000"
- "MIN 26120100001234 · SN POS01-A7F3"
- "PTU FP122026-0001-0000123"
- "SALES INVOICE" in double size
- "Invoice No. 0000000418 · 11 Dec 2026 1:15 PM"
- "Cashier: Ana R. · TAKE OUT"

### Sale (the same in every option)

A solo senior citizen, whole-bill SC.

| Item | Amount (₱) |
|------|-----------:|
| 1 Sizzling Sisig | 295.00 |
| Spice: Medium (free choice) | — |
| Egg on top (add-on) | 25.00 |
| 1 Garlic Rice | 55.00 |
| 1 Calamansi Juice | 75.00 |
| **Gross** | **450.00** |

### SC block (the same in every option)

- "SC/PWD: Senior Citizen"
- "Name: Lourdes M. Santos"
- "OSCA ID: 0423-118"
- "TIN: ____________"
- "Signature: ____________"

### Footer (the same in every option)

The supplier block, with the supplier's name, TIN and accreditation number.

Each option changes only the lines and the totals.

### A: Belongs to its dish, printed as its own line

The lines:

```
1 Sizzling Sisig                 295.00
   › Spice: Medium
   + Egg on top                   25.00
1 Garlic Rice                     55.00
1 Calamansi Juice                 75.00
```

The totals:

| Line | Amount (₱) |
|------|-----------:|
| Gross sales | 450.00 |
| Less: VAT (SC) | 48.22 |
| VAT-exempt sales | 401.78 |
| Less: SC discount 20 % | 80.35 |
| **TOTAL DUE** (double size) | **321.43** |
| Cash | 500.00 |
| Change | 178.57 |

Then the VAT breakdown:

| Line | Amount (₱) |
|------|-----------:|
| VATable sales | 0.00 |
| VAT-exempt sales | 401.78 |
| Zero-rated sales | 0.00 |
| VAT amount | 0.00 |

### B: Each add-on has its own tax settings

The owner has marked "Egg on top" as not SC/PWD eligible. Its line ends in a small "N" marker, and a
legend near the totals reads "N = not covered by SC/PWD".

The totals:

| Line | Amount (₱) |
|------|-----------:|
| Gross sales | 450.00 |
| SC/PWD-eligible items | 425.00 |
| Less: VAT (SC) | 45.54 |
| VAT-exempt sales | 379.46 |
| Less: SC discount 20 % | 75.89 |
| Other items | 25.00 |
| **TOTAL DUE** | **328.57** |
| Cash | 500.00 |
| Change | 171.43 |

Then the VAT breakdown:

| Line | Amount (₱) |
|------|-----------:|
| VATable sales | 22.32 |
| VAT-exempt sales | 379.46 |
| Zero-rated sales | 0.00 |
| VAT amount | 2.68 |

Beside the invoice, outside the paper, add a muted callout: "Same food, ₱7.14 more than A."

### C: Folded into the dish line

The lines:

```
1 Sizzling Sisig w/ Egg          320.00
1 Garlic Rice                     55.00
1 Calamansi Juice                 75.00
```

The totals are the same as A.

Beside the invoice, add a muted callout: "The extra ₱25 is not described on the invoice. The
kitchen ticket still shows Spice: Medium and + Egg on top."

### Checks

- 450 / 1.12 = 401.785…, truncated to 401.78. VAT removed = 450 − 401.78 = 48.22.
- 401.78 × 20 % = 80.356, truncated to 80.35. Due = 401.78 − 80.35 = 321.43.
- B:
  - 425 / 1.12 = 379.46, with VAT removed 45.54;
  - 379.46 × 20 % = 75.89;
  - the egg: 25 / 1.12 = 22.32, VAT 2.68;
  - due = 379.46 − 75.89 + 25.00 = 328.57.

## r2-kit-mod-screen: picking modifiers on the till (1280×800)

Base screen for all three options: the release 1 sales screen in the search and keypad first
layout.

### Header (every option)

"Casa Valenzuela Grill · POS-01 · Ana R. · Online · synced 1:02 PM · 1:03 PM". On the right, a
printer status chip: "Kitchen printers OK".

### Order panel (left, about 400 px wide, every option)

"DINE IN · Table 12 · 4 guests · Order 1-042", with these lines:

| Item | Amount (₱) |
|------|-----------:|
| 1 Sizzling Sisig | 295.00 |
| › Spice: Medium | |
| + Egg on top | 25.00 |
| 1 Crispy Pata | 695.00 |
| note "Extra crispy, sauce on the side" | |
| 2 Calamansi Juice @75.00 | 150.00 |

Subtotal so far ₱1,165.00. Lines already sent show a small "Sent 12:41" tag.

### The item being added (every option)

"US Ribeye Steak 300g", base price ₱1,250.00, with three groups:

- **Doneness** (required, pick 1): Rare / Medium rare / Medium / Medium well / Well done.
- **Side** (required, pick 1): Garlic rice / Java rice / Mashed potato / Buttered vegetables.
- **Add-ons** (optional, up to 3):
  - Mushroom gravy +₱45
  - Extra egg +₱25
  - Grilled onions +₱35

Also a "Note for kitchen" button.

### A — Panel over the menu

- A white panel about 820×700 covers the menu area to the right of the order panel, with a dimmed
  scrim behind it.
- Title "US Ribeye Steak 300g · ₱1,250.00".
- Each group is a labelled row of large buttons:
  - group labels carry "Required · pick 1" chips in amber, which turn green with a check once chosen;
  - Add-ons carries "Optional · up to 3";
  - selected: Medium rare, Mashed potato and Mushroom gravy, shown in accent fill.
- At the bottom:
  - "Note for kitchen" (outline button);
  - Cancel;
  - a primary button "Add · ₱1,295.00".

### B — Step-by-step screens

- The full content area is a wizard on step 2 of 3, with a progress bar: "1 Doneness ✓ Medium rare
  — 2 Side — 3 Add-ons".
- The four side choices are shown as big tiles, each about 280×120, with "Mashed potato" selected.
- At the bottom: Back and "Next: Add-ons". A running price reads "₱1,250.00 so far".

### C — Choices on the order line

- The menu and keypad stay visible, showing the Grill category tiles:
  - Sizzling Sisig ₱295
  - Crispy Pata ₱695
  - US Ribeye Steak 300g ₱1,250
  - Inihaw na Liempo ₱325
  - Chicken Inasal ₱215
  - Pork BBQ (3 sticks) ₱165
- In the order panel, the new last line is "1 US Ribeye Steak 300g 1,250.00". Under it are two amber
  chips, "Doneness: choose" and "Side: choose", plus a grey chip "+ Add-ons".
- The subtotal reads ₱2,415.00.
- The Send button is disabled, with the amber text "2 choices missing on US Ribeye".
- A small popover is open from the "Doneness: choose" chip, showing the five doneness buttons.
