import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
picks = {"d-arch":"b","d-arch-b-hub":"a","d-arch-b-failover":"b","d-lang":"a","d-cloud":"a","d-milestones":"a","d-visual":"a"}
b = json.load(open("board-r2.json"))
def mark(ds):
    for d in ds:
        if d["id"] in picks:
            d["status"], d["decided"] = "decided", picks[d["id"]]; d.pop("urgent", None)
        for o in d["options"]: mark(o.get("sub") or [])
mark(b["decisions"])
for d in b["decisions"]:
    if not d["area"].startswith("Round 1"):
        d["area"] = "Round 2 (decided) · " + d["area"]
b["decisions"] = json.load(open("r3-new.json")) + b["decisions"]
b["board"]["round"] = 3
b["board"]["intro"] = ("Round 3: the choices the planning team hit while planning release 1. "
                       "Everything else they need is already decided below. Reload this tab if you had it open.")
json.dump(b, open("board-r3.json","w"), ensure_ascii=False)
print("ok")
