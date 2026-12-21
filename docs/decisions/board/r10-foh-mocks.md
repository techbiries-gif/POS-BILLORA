# Release 2 front of house: mock briefs (round 10)

Mock briefs for the three visual decisions in `r10-foh.json`: `r2-foh-floor`, `r2-foh-split-screen`
and `r2-foh-prebill`. Each option gets one high-fidelity static mock. All the mocks use the same
restaurant, table and numbers so they can be compared side by side. Only the layout differs.

## Rules for every mock

- Output JSON `{"width":W,"height":H,"caption":"<one line>","html":"<markup>","css":"<styles>"}`.
  Static HTML and CSS only. No `<script>`, no `on*` attributes, no external images (inline SVG only).
  The root element is exactly W×H with `overflow: hidden`.
- Fonts: "Public Sans" (UI), "Bricolage Grotesque" (headings and large numbers), "JetBrains Mono"
  (codes, table numbers, receipt text). No `@import` or `@font-face`.
- Use `font-variant-numeric: tabular-nums` on every amount. Use 8 px spacing and touch targets at
  least 56 px tall. It should look like a finished product, not a wireframe.
- Daylight tokens: `--bg #F4F6F5`, `--panel #FFFFFF`, `--ink #17201C`, `--muted #5E6B65`,
  `--line #DCE3E0`, `--accent #0F6E58` (primary, selected), `--accent-soft #DDF0E9`,
  `--amber #B86A00` / soft `#FCEBD2` (SC/PWD, warnings), `--danger #B3261E`.
- Table status colours (small stripe or dot plus a word, never colour alone):
  - Free: `--line` outline
  - Open: `--accent`
  - Bill printed: `--amber`
  - Part paid: `#2F7FC2`
  - On another till (hub offline): grey `#8A958F`, with a lock icon
- Validate the JSON with `python3 -c "import json;json.load(open(PATH))"`.

## Shared content (use exactly)

Store: **Casa Valenzuela Grill** · Terminal **POS-01** · Cashier **Ana R.** · Clock **7:42 PM** ·
Hub connected (green dot) unless the brief says otherwise.

**Table 12**: Main hall, 4 guests, seated 6:44 PM (58 min), waiter Jun M., dine-in. Service charge
is 10 % before VAT, and carries 12 % VAT. It is not charged on the SC/PWD share.

| Seat | Dishes | Amount |
|------|--------|--------|
| 1 (senior: Remedios Santos, OSCA ID 0412-7781) | Sinigang na Hipon ₱505.00 · Garlic Rice ₱55.00 | ₱560.00 |
| 2 | Sizzling Sisig ₱385.00 · Garlic Rice ₱55.00 · Calamansi Juice ₱120.00 | ₱560.00 |
| 3 | Bangus Belly ₱445.00 · Garlic Rice ₱55.00 · Iced Tea ₱60.00 | ₱560.00 |
| 4 | Chicken Inasal ₱325.00 · Garlic Rice ₱55.00 · Halo-Halo ₱180.00 | ₱560.00 |
| | **Food total** | **₱2,240.00** |

Whole table, before any SC/PWD discount (VAT = total − VATable, as decided in round 3):

- Subtotal ₱2,240.00, of which VATable sales ₱2,000.00 and VAT 12 % ₱240.00
- Service charge 10 % ₱200.00, VAT on service charge ₱24.00
- **Total due ₱2,464.00**

The table split by seat, with the senior discount on bill 1:

| Bill | Food | VATable | VAT | SC/PWD | Serv. chg + VAT | Due |
|------|------|---------|-----|--------|-----------------|-----|
| 1 (Remedios, SC) | ₱560.00 | — | — | VAT-exempt ₱500.00, VAT removed ₱60.00, SC 20 % −₱100.00 | — | **₱400.00** |
| 2 | ₱560.00 | ₱500.00 | ₱60.00 | — | ₱50.00 + ₱6.00 | **₱616.00** |
| 3 | ₱560.00 | ₱500.00 | ₱60.00 | — | ₱50.00 + ₱6.00 | **₱616.00** |
| 4 | ₱560.00 | ₱500.00 | ₱60.00 | — | ₱50.00 + ₱6.00 | **₱616.00** |
| | | | | | **Table total** | **₱2,248.00** |

Other tables on the floor (for the floor mocks):

- Main hall (1–12):
  - 1 Free · 2 Free
  - 3 Open, 2 guests, ₱865.00, 22 min
  - 4 Free
  - 5 Bill printed, 6 guests, ₱4,312.00, 1 h 15 min
  - 6 Free
  - 7 Open, 3 guests, ₱1,190.00, 9 min
  - 8 Part paid, 5 guests, ₱1,232.00 left of ₱3,080.00
  - 9 Free · 10 Free
  - 11 Open, 2 guests, ₱640.00, 31 min
  - 12 Open (Table 12 above) ₱2,240.00, 58 min
- Al fresco (A1–A6):
  - A1 Open, 4 guests, ₱1,575.00, 40 min
  - A2 Free · A3 Free
  - A4 Open (shown grey with a lock and "On POS-03" only in variants that show the hub offline), 2 guests, ₱720.00
  - A5 Free · A6 Free
- VIP (V1, V2): V1 Open, 10 guests, ₱9,860.00, 1 h 32 min · V2 Free
- Open orders without a table: **101 "Kuya Jun" take-out**, ₱455.00, 6 min

---

## r2-foh-floor: what staff see when they pick a table (1280×800, till landscape)

Top bar on every option: store name, POS-01, Ana R., 7:42 PM, a hub status chip ("Hub connected"),
and a "New order" button. Show the summary "Open 9 · Free 11 · Covers 39". Covers is the sum of
guests at open tables: 2 + 6 + 3 + 5 + 2 + 4 + 4 + 10 + 2 + 1 for the take-out order. Recompute it
if the content changes.

### Option a: drawn floor map

- The Main hall drawn as a room plan on a light grid: walls, the entrance at the bottom, a bar
  counter along the right wall and a kitchen pass at the top.
- Tables are drawn to shape: round 2-seaters, square 4-seaters, and a long 6-seater for table 5.
  Each shows its number, a status colour, the guest count and the total.
- Tabs above the map: Main hall (selected) · Al fresco · VIP.
- Table 12 is selected (accent ring). A side panel on the right (about 320 px) shows Table 12:
  4 guests, Jun M., seated 6:44 PM, ₱2,240.00, and the buttons Open, Print bill, Move, Split.
- Legend strip at the bottom: Free, Open, Bill printed, Part paid.
- Caption: "Option A: floor map, Main hall, Table 12 selected".

### Option b: table tiles by area, with keypad (recommended)

- Left area (about 900 px): sections headed Main hall, Al fresco, VIP, then "Open orders" for 101.
  Tiles are about 128×104 px.
- Each tile shows:
  - the table number large (Bricolage)
  - a status word and a 6 px status stripe at the top
  - guests, the time seated, and the total
  - free tiles are plain and say "Free · 4 seats"
- Table 12 is selected.
- Right column (about 340 px):
  - a numeric keypad with a display reading "12" and a large "Open table 12" button
  - below it, the Table 12 summary: 4 guests, Jun M., ₱2,240.00, and buttons Print bill, Move, Split
- Show this variant with the **hub offline**:
  - the top-bar chip is amber: "Hub offline – working on this till"
  - tile A4 is grey with a lock and "On POS-03"
  - a small note under the keypad: "Tables held on other tills are read-only until the hub is back.
    A supervisor can take one over."
- Caption: "Option B: table tiles with keypad, hub offline (A4 held on POS-03)".

### Option c: list of open bills

- A full-width table list with these columns:
  - Table
  - Area
  - Guests
  - Waiter
  - Seated
  - Status
  - Total
- It has ten rows, the open orders from the content above, sorted by time seated (oldest first).
  Order 101 shows "Take-out · Kuya Jun".
- Table 12 row selected.
- Right column: keypad with "Table no." display, buttons "Open / new table" and "Find".
- No free tables are shown. A muted note says "11 tables free".
- Caption: "Option C: open bills list, Table 12 selected".

---

## r2-foh-split-screen: the split bill screen (1280×800, till landscape)

Every option shows Table 12, already split by seat into 4 bills with the totals above. A header
reads "Split bill · Table 12 · 4 guests · ₱2,240.00 food". Each bill shows its food total and its
"Due" amount: ₱400.00 or ₱616.00. Bill 1 carries an amber "SC – Remedios Santos" tag. The bottom
bar holds:

- "Cancel split"
- "Print all bills"
- "Pay selected bill" (primary)

Somewhere visible, a check line reads "Bills add up to ₱2,248.00 · nothing left unassigned" with a
green tick.

### Option a: bill columns side by side (recommended)

- Narrow left column "Table 12" (about 260 px). It lists the dishes that are still unassigned, which
  is none, so it shows the empty state "All dishes assigned". Below it are the method buttons:
  By item · By seat (selected) · Evenly · Share dish.
- Four equal columns "Bill 1" to "Bill 4", each with:
  - the dish rows (qty, name, amount) and a seat badge
  - a footer with food, service charge + VAT (bills 2–4) or "SC 20 % −₱100.00" (bill 1), and Due
- Bill 2 is selected (accent outline).
- In Bill 3, the "Iced Tea" row is shown highlighted as "tap a bill to move" to show the
  interaction.
- Pager arrows "< Bills 1–4 of 4 >".
- Caption: "Option A: bill columns, split by seat, Bill 2 selected".

### Option b: one guest at a time

- Tabs across the top: Guest 1 (amber SC dot) · Guest 2 (selected) · Guest 3 · Guest 4. Each tab
  shows its due amount.
- The body is the full list of Table 12's 11 dishes as large rows (64 px). Each row has a check
  box, the dish, the amount, and a chip naming the guest it is on.
- Guest 2's three dishes are ticked. Others are greyed with "Guest 1", "Guest 3" or "Guest 4" chips.
- Right panel: Guest 2 summary: food ₱560.00, VATable ₱500.00, VAT ₱60.00, service charge ₱50.00,
  VAT on service charge ₱6.00, Due ₱616.00, and the "Pay Guest 2" button.
- Caption: "Option B: one guest at a time, Guest 2".

### Option c: seat cards

- A 2×2 grid of cards: Seat 1 to Seat 4, each with its dishes and Due. Seat 1 has the amber SC tag
  and "₱400.00".
- Above the grid is a thin "Shared" card, empty: "Drag a dish here to share it".
- Each card has its own "Pay" button.
- Seat 2 card raised. A dragged "Calamansi Juice" chip is shown mid-drag between Seat 2 and Seat 3,
  with a drop highlight on Seat 3.
- Caption: "Option C: seat cards, dragging Calamansi Juice".

---

## r2-foh-prebill: the bill printed before payment (302 px wide, 80 mm receipt, height as needed, about 900–1100)

Draw it as thermal paper: a white strip on a light grey surround, JetBrains Mono 12–13 px, 42
characters per line, with a dashed rule between sections. Every option prints the business header
the same way as the release 1 invoice:

- CASA VALENZUELA GRILL INC.
- "Casa Valenzuela Grill – Maginhawa"
- 123 Maginhawa St., Teachers Village East, Quezon City
- VAT REG TIN 123-456-789-00000
- MIN 2412-0001-POS01

The body is the whole of Table 12 before any discount:

- the 11 dishes (qty, name, amount)
- Subtotal ₱2,240.00
- Service charge 10 % ₱200.00
- VATable sales ₱2,000.00
- VAT 12 % ₱240.00
- VAT on service charge ₱24.00
- TOTAL DUE ₱2,464.00

Add the line "Senior Citizen / PWD discount is applied at payment. Please show your ID." Then
"Table 12 · Guests 4 · Server Jun M. · POS-01 · Ana R. · 12/11/2026 7:42 PM".

### Option a: unnumbered bill with warnings (recommended)

- Title "BILL" (double height). No number.
- After the totals, a block "Split by seat" showing Bill 1 ₱560.00 · Bill 2 ₱560.00 · Bill 3
  ₱560.00 · Bill 4 ₱560.00 (food before service charge). This shows that the bill can print per
  split.
- The footer is centred and bold:
  - "THIS IS NOT AN OFFICIAL RECEIPT"
  - "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX"
  - "Your sales invoice will be issued upon payment."
- Caption: "Option A: unnumbered bill, Table 12".

### Option b: numbered statement

- Title "STATEMENT OF ACCOUNT" with "No. S-000123" on the next line.
- Same body as a, without the split block.
- The footer has the same two warning lines, plus "Statement no. is not an invoice no."
- Caption: "Option B: numbered statement S-000123".

### Option c: no printed bill (screen shown instead)

- This mock is **1280×800**, not 302 wide. It shows a guest-facing "Your bill" screen on the till,
  turned towards the table:
  - the large total ₱2,464.00
  - the dish list in two columns
  - the service charge and VAT lines
  - the SC/PWD line
  - a "Ready to pay" button for staff
- Caption: "Option C: bill shown on screen, no paper".
