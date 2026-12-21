import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
b = json.load(open("board-r7.json"))
r8 = [
 {"id":"d-retire-till","area":"Round 8 · Release 1 · Store setup","question":"How are a removed till's unsent sales recovered?",
  "why":"Every invoice must reach the journal the BIR can audit. Today a till that was deactivated in the back office can't be paired again, so its unsent sales only come back if someone reactivates it. I recommend A: a proper \"retire till\" step that won't finish until the till's sales are in.",
  "urgent":True,"recommended":"a","options":[
   {"id":"a","name":"\"Retire till\" waits for its sales","summary":"Removing a till first shows how many of its sales the hub hasn't received; it stays \"retiring\" (re-pairable, no new sales) until they arrive, then retires.","pros":["No invoice can be lost by removing a till","Clear status for managers and head office"],"cons":["A dead till (broken, stolen) never finishes retiring without a support override"],"sub":[]},
   {"id":"b","name":"Reactivate to recover","summary":"Keep today's rule: to recover sales, reactivate the till in the back office, pair it, let it send, then remove it again.","pros":["No new work"],"cons":["Easy to forget; sales stay stranded until someone notices","Relies on staff knowing the workaround"],"sub":[]},
   {"id":"c","name":"Warn only","summary":"The back office warns when a till with unsent sales is removed, but lets it happen.","pros":["Small change"],"cons":["Warnings get clicked past; the gap appears at the BIR audit"],"sub":[]}]},
 {"id":"d-no-sale","area":"Round 8 · Release 1 · Day-end","question":"Should cashiers be able to open the drawer without a sale (\"No sale\")?",
  "why":"Stores need it for giving change or a cash count, but it's also the classic way cash goes missing, which is why readings count drawer opens. The journal already supports it. I recommend A: allowed, but only with a supervisor PIN and a reason.",
  "recommended":"a","options":[
   {"id":"a","name":"Yes, supervisor PIN and reason","summary":"A \"No sale\" key opens the drawer after a supervisor PIN and a reason (change, count, other); journaled and counted on the readings.","pros":["Covers real store needs","Every open is tied to a supervisor and a reason"],"cons":["Supervisor must be at the counter each time"],"sub":[]},
   {"id":"b","name":"Yes, cashier alone","summary":"Any cashier can open the drawer; it's journaled and counted.","pros":["Fastest at the counter"],"cons":["Weak control over cash"],"sub":[]},
   {"id":"c","name":"Not in release 1","summary":"The drawer opens only with a cash sale, void or refund; use the key for anything else.","pros":["No work, tightest control"],"cons":["Staff use the physical key, which nothing records"],"sub":[]}]},
 {"id":"d-repair-backlog","area":"Round 8 · Release 1 · Store setup","question":"How many unsent records can a till carry through re-pairing?",
  "why":"Re-pairing sends a summary of the till's unsent records to the hub to prove nothing was altered. It's capped at 5,000 records (several busy days offline); above that the screen says to call support. I recommend A: a busy till rarely gets that far behind without someone noticing.",
  "recommended":"a","options":[
   {"id":"a","name":"Keep the 5,000 cap","summary":"Above 5,000 unsent records the re-pair screen says to call support.","pros":["Already built and tested","Keeps the pairing request small"],"cons":["A very long outage needs our team"],"sub":[]},
   {"id":"b","name":"No limit, sent in pages","summary":"The till sends the summary in pages, so any backlog can re-pair.","pros":["Never needs support"],"cons":["More code in the safety-critical pairing path"],"sub":[]},
   {"id":"c","name":"Raise the cap to 50,000","summary":"Same design, larger limit.","pros":["Tiny change"],"cons":["Big single request on slow store Wi-Fi"],"sub":[]}]},
]
b["decisions"] = r8 + b["decisions"]
b["board"]["round"] = 8
b["board"]["intro"] = "Round 7 is built and tested. Round 8 has three questions that came up while building it. Everything decided earlier is kept below."
json.dump(b, open("board-r8.json","w"), ensure_ascii=False)
