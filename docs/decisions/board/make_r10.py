import json, os, glob
os.chdir(os.path.dirname(os.path.abspath(__file__)))
R="/Users/hvstle/Documents/GitHub/pos-base/docs/decisions/board/"
b=json.load(open("board-r9.json"))
for d in b["decisions"]: d.pop("urgent",None)
new=json.load(open(R+"r10-foh.json"))+json.load(open(R+"r10-kit.json"))
missing=[]
def attach(ds):
    for d in ds:
        d.pop("visual",None)
        for o in d["options"]:
            f=f"{R}mocks-r10/{d['id']}-{o['id']}.json"
            if os.path.exists(f): o["mock"]=json.load(open(f))
            elif "mock" in o and o["mock"] is None and d["id"] in VIS: missing.append(f)
            attach(o.get("sub") or [])
VIS={os.path.basename(f).rsplit("-",1)[0] for f in glob.glob(R+"mocks-r10/*.json")}
attach(new)
print("visual:",sorted(VIS)); print("missing:",missing)
for d in new: d["area"]="Round 10 · "+d["area"]
b["decisions"]=new+b["decisions"]
b["board"]["round"]=10
b["board"]["intro"]="Release 2 planning: tables, split bills, kitchen printing and modifiers. 28 questions; the urgent ones are marked. Screens and printouts have mockups — click one to see it full size. Everything decided earlier is kept below."
json.dump(b,open("board-r10.json","w"),ensure_ascii=False)
