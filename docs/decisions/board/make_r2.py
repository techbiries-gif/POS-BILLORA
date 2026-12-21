import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
picks = {"d-audience": "b", "d-audience-b-segment": "a", "d-audience-b-tenancy": "a", "d-bir": "a",
         "d-device": "c", "d-device-c-offline": "a", "d-device-c-printing": "a", "d-sales-layout": "c",
         "d-scope": "c", "d-tax": "b", "d-tax-b-rounding": "b"}
b = json.load(open("board-r1-full.json"))

def mark(ds):
    for d in ds:
        if d["id"] in picks:
            d["status"], d["decided"] = "decided", picks[d["id"]]
            d.pop("urgent", None)
        for o in d["options"]:
            mark(o.get("sub") or [])
mark(b["decisions"])
for d in b["decisions"]:
    d["area"] = "Round 1 (decided) · " + d["area"]
new = json.load(open("r2-new.json"))
for d in new:
    if d["id"] == "d-visual":
        for o in d["options"]:
            o["mock"] = json.load(open(f"vis-{o['id']}.json"))
b["decisions"] = new + b["decisions"]
b["board"]["round"] = 2
b["board"]["intro"] = ("Round 2 settles how it's built, how the full feature set is split into releases, and the look of the "
                       "sales screen. Round 1 answers are kept below for reference.")
json.dump(b, open("board-r2.json", "w"), ensure_ascii=False)
print("ok")
