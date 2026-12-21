# Decision board JSON

`scripts/build_board.py` reads this and embeds it into
`assets/decision-board.html`. It rejects a board that breaks the rules
below and prints what to fix.

```json
{
  "board": {
    "id": "pos-base",
    "title": "POS Base Decisions",
    "project": "pos-base",
    "round": 1,
    "intro": "One or two sentences: what this round settles and why now."
  },
  "decisions": [
    {
      "id": "d-platform",
      "area": "Platform",
      "question": "What does the cashier run it on?",
      "why": "Decides offline behaviour, printer drivers and cost per lane. I recommend B because ...",
      "urgent": true,
      "status": "open",
      "recommended": "b",
      "options": [
        {
          "id": "a",
          "name": "Browser app",
          "summary": "Runs in Chrome on any device.",
          "pros": ["...", "..."],
          "cons": ["...", "..."],
          "mock": null,
          "sub": []
        }
      ]
    }
  ]
}
```

## Rules

- `id`s: letters, digits, `-` `_` `.` only. Decision ids are unique across
  the whole board, sub-decisions included, and stay the same across rounds
  (picks are stored by id).
- Exactly 3 `options` per decision, with ids unique within the decision.
- `recommended` is one of the option ids.
- `status`: `"open"` (default) or `"decided"`. A decided decision may carry
  `"decided": "<option id>"` and shows as settled.
- `area` groups decisions on the page; keep areas few (3–7 per round).
- `sub`: decisions that only apply if that option is picked, same shape,
  at most two levels deep in total.
- `urgent`: optional; urgent decisions are flagged at the top.

## Mockups

`mock` is `null` or:

```json
{
  "width": 1280,
  "height": 800,
  "html": "<div class=\"screen\">...</div>",
  "css": ".screen { ... }",
  "caption": "Sales screen, dine-in order, 3 items"
}
```

- `width`/`height` are the real device size in CSS pixels (tablet
  landscape 1280×800, phone 390×844, desktop 1440×900, 80mm receipt
  302×any). The board scales it to fit and opens it full size on click.
- It renders inside a shadow root, so its CSS can't leak out and the
  page's can't leak in. Give it its own colors (fixed, one theme per
  mock is fine: it's a picture of the product).
- Fonts: `@font-face` inside a shadow root is ignored by browsers, so a
  mock can only use fonts the board page loads: "Public Sans" (UI text),
  "Bricolage Grotesque" (display), "JetBrains Mono" (numbers, codes),
  plus system fonts. To offer another typeface as an option, add it to
  the Google Fonts `<link>` in `assets/decision-board.html` first.
- No scripts: `<script>` and `on*=` attributes are stripped. Show states
  with static content (draw the open dropdown, the toast, the filled
  form).
- Images must be inline `data:` URIs or inline SVG.
- Keep each mock under ~150 KB; the whole board must stay under 16 MB.
