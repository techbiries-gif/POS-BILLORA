#!/usr/bin/env python3
"""Validate a decision-board JSON file and embed it into the board template.

Usage: build_board.py <board.json> <out.html>
"""
import json
import re
import sys
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parent.parent / "assets" / "decision-board.html"
ID_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,120}$")
MAX_DEPTH = 2


def validate(board):
    errors = []
    seen = set()

    meta = board.get("board") or {}
    for key in ("id", "title"):
        if not meta.get(key):
            errors.append(f"board.{key} is required")

    def walk(decisions, depth, where):
        if decisions and depth > MAX_DEPTH:
            errors.append(f"{where}: sub-decisions go at most {MAX_DEPTH} levels deep")
            return
        for d in decisions:
            did = d.get("id", "")
            label = f"{where}/{did or '?'}"
            if not ID_RE.match(did) or did.startswith("_"):
                errors.append(f"{label}: bad decision id (letters, digits, - _ . only; not starting with _)")
            elif did in seen:
                errors.append(f"{label}: duplicate decision id")
            seen.add(did)
            if not d.get("question"):
                errors.append(f"{label}: question is required")
            opts = d.get("options") or []
            if len(opts) != 3:
                errors.append(f"{label}: needs exactly 3 options, has {len(opts)}")
            oids = [o.get("id", "") for o in opts]
            if len(set(oids)) != len(oids) or not all(ID_RE.match(o) for o in oids):
                errors.append(f"{label}: option ids must be unique and valid")
            if d.get("recommended") not in oids:
                errors.append(f"{label}: recommended must be one of {oids}")
            if d.get("status", "open") not in ("open", "decided"):
                errors.append(f"{label}: status must be open or decided")
            for o in opts:
                if not o.get("name"):
                    errors.append(f"{label}/{o.get('id')}: option name is required")
                mock = o.get("mock")
                if mock:
                    if not mock.get("html") or not mock.get("width") or not mock.get("height"):
                        errors.append(f"{label}/{o.get('id')}: mock needs html, width and height")
                walk(o.get("sub") or [], depth + 1, f"{label}/{o.get('id')}")

    decisions = board.get("decisions") or []
    if not decisions:
        errors.append("decisions is empty")
    walk(decisions, 1, "")
    return errors


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    board = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    errors = validate(board)
    if errors:
        print("Board is invalid:", *errors, sep="\n  ", file=sys.stderr)
        sys.exit(1)
    # JSON inside <script>: escape < so no "</script>" can close the tag early.
    data = json.dumps(board, ensure_ascii=False).replace("<", "\\u003c")
    html = TEMPLATE.read_text(encoding="utf-8")
    title = re.sub(r"[<>&\"]", "", board["board"]["title"])
    html = html.replace("__BOARD_TITLE__", title).replace("__BOARD_DATA__", data)
    Path(sys.argv[2]).write_text(html, encoding="utf-8")
    count = len(re.findall(r'"question"', data))
    print(f"Board written: {sys.argv[2]} ({count} decisions, {len(html) // 1024} KB)")


if __name__ == "__main__":
    main()
