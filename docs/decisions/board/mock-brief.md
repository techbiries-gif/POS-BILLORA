# Mock brief: POS sales screen (shared by all three options)

You are drawing ONE high-fidelity static mockup of the cashier's sales screen of a restaurant POS
for the Philippines. It will be compared side by side with two other layouts, so use EXACTLY this
content and these tokens; only the layout differs.

## Output
Write a JSON file (path given in your task) with exactly:
{"width":1280,"height":800,"caption":"<one line>","html":"<markup>","css":"<styles>"}
- Static HTML + CSS only. No <script>, no on* attributes, no external images (inline SVG only).
- It renders inside a shadow root of size 1280x800. Root element should be 1280x800, overflow hidden.
- Fonts: only "Public Sans" (UI), "Bricolage Grotesque" (big numbers/headings optional),
  "JetBrains Mono" (codes, PLU numbers) are available. No @import, no @font-face.
- Use `font-variant-numeric: tabular-nums` on all money.
- It must look like a real, shipped product at high fidelity: crisp alignment, consistent 8px spacing,
  touch targets >= 56px tall, clear hierarchy. Not a wireframe. No lorem ipsum, no grey placeholder boxes.
- Validate your JSON parses (python3 -c "import json;json.load(open(PATH))").

## Tokens (light theme)
--bg #F4F6F5  --panel #FFFFFF  --ink #17201C  --muted #5E6B65  --line #DCE3E0
--accent #0F6E58 (primary action, selected)  --accent-soft #DDF0E9
--amber #B86A00 / soft #FCEBD2 (discount, SC/PWD)  --danger #B3261E (void)
Category tile colours (muted, used as a 6px top stripe or small swatch, never full loud fills):
Grill #C2562F, Soups #2F7FC2, Rice #9A7B2F, Drinks #2F9A8A, Desserts #A1447A, Merienda #6A5BC2

## Content (use exactly)
Store: "Casa Valenzuela Grill" · Terminal POS-01 · Cashier: Ana R. · Shift opened 07:58 · Clock 12:41 PM
Sales category: DINE IN (other categories available: TAKE OUT, DELIVERY) · Table 11 · Guests 2
Order #A15-000057
Categories: Grill, Soups, Rice, Drinks, Desserts, Merienda (Grill is selected)
Grill items (PLU, name, price): 10001 Chicken Inasal 189.00; 10002 Pork BBQ (3 sticks) 150.00;
10003 Liempo 225.00; 10004 Bangus Belly 265.00; 10005 Isaw (5 sticks) 95.00; 10006 Grilled Squid 310.00;
10007 Chicken Pecho 199.00; 10008 Beef Tapa Skewers 175.00 (sold out — show it disabled)
Order lines:
  1 x Chicken Inasal 189.00  (modifier: "Extra java rice" +0.00 shown under it)
  1 x Sinigang na Baboy 245.00
  2 x Garlic Rice @45.00 = 90.00
  1 x Calamansi Juice 65.00  (this line is selected/highlighted)
Totals (VAT-inclusive pricing, 12% VAT):
  Subtotal 589.00 · Discount 0.00 · VATable sales 525.89 · VAT 12% 63.11 · TOTAL DUE ₱589.00
Function keys the screen must offer somewhere: Qty, Void Item, Modifier, Discount, SC/PWD, Hold, Recall,
Split Bill, Print Bill, Tables, Price Check, More; and the primary action PAY ₱589.00.
Also show: an offline/online indicator ("Online · synced 12:40") and the printer status ("Kitchen printer OK").
Currency symbol ₱. Amounts with 2 decimals.
