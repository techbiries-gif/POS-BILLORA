import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
picks = {"d-till-devices":"b"}
b = json.load(open("board-r4.json"))
def mark(ds):
    for d in ds:
        if d["id"] in picks:
            d["status"], d["decided"] = "decided", picks[d["id"]]; d.pop("urgent", None)
        for o in d["options"]: mark(o.get("sub") or [])
mark(b["decisions"])
for d in b["decisions"]:
    if not d["area"].startswith("Round"):
        d["area"] = "Round 4 (decided) · " + d["area"]
b["decisions"] = json.load(open("r5-new.json")) + b["decisions"]
b["board"]["round"] = 5
b["board"]["intro"] = ("Round 5: the last two questions before building starts. Everything else is decided below. "
                       "Reload this tab if you had it open.")
json.dump(b, open("board-r5.json","w"), ensure_ascii=False)
print("ok")
