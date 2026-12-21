import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
picks = {"d-print-down":"a","d-https":"a","d-hub-update":"a","d-vat-trunc":"a","d-service-charge":"b","d-void-series":"a",
         "d-business-day":"a","d-training":"b","d-onboarding":"b","d-store-prices":"a","d-hub-auth":"a"}
b = json.load(open("board-r3.json"))
def mark(ds):
    for d in ds:
        if d["id"] in picks:
            d["status"], d["decided"] = "decided", picks[d["id"]]; d.pop("urgent", None)
        for o in d["options"]: mark(o.get("sub") or [])
mark(b["decisions"])
for d in b["decisions"]:
    if not d["area"].startswith("Round"):
        d["area"] = "Round 3 (decided) · " + d["area"]
b["decisions"] = json.load(open("r4-new.json")) + b["decisions"]
b["board"]["round"] = 4
b["board"]["intro"] = ("Round 4: one follow-up to your question about mobile. Everything else is decided below. "
                       "Reload this tab if you had it open.")
json.dump(b, open("board-r4.json","w"), ensure_ascii=False)
print("ok")
