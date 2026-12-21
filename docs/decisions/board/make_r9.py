import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
b = json.load(open("board-r8.json"))
r9 = [{"id":"d-retire-unused","area":"Round 9 · Release 1 · Store setup","question":"Can an owner finish retiring a till that never sent anything?",
  "why":"A till that was never paired (set up by mistake, or the device never arrived) has no sales to wait for, but today only our support team can finish retiring it. I recommend A: owners can finish it themselves when the cloud has no records from that till at all; anything else still needs support.",
  "recommended":"a","options":[
   {"id":"a","name":"Owner can, if it never sent a record","summary":"\"Finish retiring\" appears for the owner only when the cloud holds no records from that till and it was never paired; it's audited like any status change.","pros":["No support ticket for a simple setup mistake","Can't hide sales: a till with any record still waits"],"cons":["A till paired but offline since day one looks the same as never used, unless we also require \"never paired\""],"sub":[]},
   {"id":"b","name":"Support only","summary":"Keep today's rule: only a platform admin can force-retire, with a reason.","pros":["No work; one strict path"],"cons":["Support tickets for harmless cases"],"sub":[]},
   {"id":"c","name":"Owner can force-retire any till, with a reason","summary":"Owners get the force-retire override for any till; it's audited and shown to head office.","pros":["Owners never wait for support"],"cons":["A till's unsent invoices can be abandoned by the owner, a BIR risk"],"sub":[]}]}]
b["decisions"] = r9 + b["decisions"]
b["board"]["round"] = 9
b["board"]["intro"] = "Round 8 is built and tested. Round 9 has one question. Everything decided earlier is kept below."
json.dump(b, open("board-r9.json","w"), ensure_ascii=False)
