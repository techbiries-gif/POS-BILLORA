import json, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
b = json.load(open("board-r6.json"))
for d in b["decisions"]:
    d.pop("urgent", None)

CSS = """.s{position:relative;width:1280px;height:800px;background:#fbfaf7;font-family:'Public Sans',system-ui,sans-serif;color:#1d2320;overflow:hidden}
.top{height:56px;display:flex;align-items:center;gap:16px;padding:0 24px;border-bottom:1px solid #e2ded6;background:#fff;font-size:15px}
.top b{font-family:'Bricolage Grotesque',sans-serif;font-size:18px}.top .sp{flex:1}.muted{color:#55605a}
.body{display:grid;grid-template-columns:1fr 400px;height:744px}
.items{padding:24px;display:grid;grid-template-columns:repeat(4,1fr);gap:12px;align-content:start}
.k{height:88px;border:1px solid #e2ded6;border-radius:6px;background:#fff;padding:12px;font-size:15px;display:flex;flex-direction:column;justify-content:space-between}
.k span{font-family:'JetBrains Mono',monospace;color:#55605a;font-size:14px}
.cart{border-left:1px solid #e2ded6;background:#fff;padding:24px;display:flex;flex-direction:column;gap:12px;font-size:15px}
.row{display:flex;justify-content:space-between}.row span:last-child{font-family:'JetBrains Mono',monospace}
.tot{margin-top:auto;border-top:1px solid #e2ded6;padding-top:16px;font-size:22px;font-weight:600}
.pay{height:64px;border-radius:6px;background:#11705a;color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:600}
.pay.off{background:#e2ded6;color:#55605a}
.scrim{position:absolute;inset:0;background:rgba(29,35,32,.45);display:flex;align-items:center;justify-content:center}
.dlg{width:520px;background:#fff;border-radius:8px;padding:32px;display:flex;flex-direction:column;gap:16px}
.dlg h2{margin:0;font-family:'Bricolage Grotesque',sans-serif;font-size:26px}
.dlg p{margin:0;font-size:16px;line-height:1.5;color:#55605a}
.code{font-family:'JetBrains Mono',monospace;font-size:28px;letter-spacing:.08em;border:1px solid #e2ded6;border-radius:6px;padding:14px;text-align:center;color:#55605a}
.btn{height:56px;border-radius:6px;background:#11705a;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:17px}
.btn.ghost{background:#fff;color:#1d2320;border:1px solid #e2ded6}
.warn{background:#fff4dc;color:#8a5a00;padding:12px 24px;font-size:15px;display:flex;gap:16px;align-items:center;border-bottom:1px solid #f0dfb5}
.warn b{color:#6b4500}.warn .sp{flex:1}.warn u{font-weight:600}
.danger{background:#fbe9e7;color:#b3261e}.danger b{color:#8c1d17}"""
ITEMS = "".join(f'<div class="k">{n}<span>₱{p}</span></div>' for n,p in [("Chicken Inasal","189.00"),("Pork Sisig","229.00"),("Kare-Kare","389.00"),("Sinigang na Hipon","349.00"),("Garlic Rice","45.00"),("Halo-Halo","135.00"),("Calamansi Juice","75.00"),("San Mig Light","95.00")])
CART = '<div class="row"><span>2 × Chicken Inasal</span><span>378.00</span></div><div class="row"><span>1 × Garlic Rice</span><span>45.00</span></div><div class="row"><span>1 × Calamansi Juice</span><span>75.00</span></div><div class="row tot"><span>Total</span><span>₱498.00</span></div>'
def screen(banner="", overlay="", payoff=False):
    return (f'<div class="s"><div class="top"><b>Kusina ni Aling Rosa</b><span class="muted">Till 2 · Front counter</span><span class="sp"></span><span class="muted">Cashier: Joy M.</span></div>'
            f'{banner}<div class="body"><div class="items">{ITEMS}</div><div class="cart">{CART}<div class="pay{" off" if payoff else ""}">Pay ₱498.00</div></div></div>{overlay}</div>')
def mock(html, cap): return {"width":1280,"height":800,"html":html,"css":CSS,"caption":cap}

block = screen(overlay='<div class="scrim"><div class="dlg"><h2>This till needs to be paired again</h2><p>The store hub no longer recognises Till 2 (it was removed or replaced in the back office). 3 sales on this till have not reached the hub yet; they are kept safely and will send once the till is paired.</p><div class="code">_____-_____</div><p>Ask a manager for a new pairing code from the back office.</p><div class="btn">Pair till</div></div></div>')
banner = screen(banner='<div class="warn danger"><b>Not connected to the hub.</b> This till was removed in the back office. Sales still print but stay on this till.<span class="sp"></span><u>Pair again</u></div>')
quiet = screen(banner='<div class="warn"><b>Working offline.</b> 3 sales waiting to send to the hub.<span class="sp"></span><span>Retrying…</span></div>')

r7 = [
 {"id":"d-drawer-count","area":"Round 7 · Release 1 · Day-end","question":"How is \"Drawer opens\" counted on the X and Z readings?",
  "why":"The whole-system test found the readings always print 0 drawer opens: the till opens the drawer but never writes it in the journal. The count is a cash-control figure the Raptor reading carries, and a journal entry is what an auditor can check. I recommend A.",
  "urgent":True,"recommended":"a","options":[
   {"id":"a","name":"Till journals every drawer open","summary":"Each cash sale, cash void, cash refund and \"No sale\" open writes a drawer.opened entry; the reading counts them.","pros":["Count matches what actually happened, even when the hub is down","Shows in the electronic journal for audits","Small change in the till"],"cons":["One more journal entry per cash sale"],"sub":[]},
   {"id":"b","name":"Drop the line from the readings","summary":"Remove \"Drawer opens\" from the X and Z readings.","pros":["No work"],"cons":["Loses a cash-control figure managers use to spot no-sale abuse","Departs from the Raptor reading layout"],"sub":[]},
   {"id":"c","name":"Hub counts drawer pulses it sends","summary":"The hub counts the drawer kicks in the print jobs it sends to printers.","pros":["No till change"],"cons":["Misses every open while the hub is down (printing through the helper)","Counts a kick even if the print failed"],"sub":[]}]},
 {"id":"d-revoked-till","area":"Round 7 · Release 1 · Store setup","question":"What does a till do when the hub stops recognising it?",
  "why":"If a till is removed or replaced in the back office, today it keeps retrying for ever and only shows \"offline\", so staff never learn why sales aren't reaching the hub. I recommend A: stop and ask for pairing, while keeping every unsent sale.",
  "recommended":"a","options":[
   {"id":"a","name":"Block and ask to re-pair","summary":"A full-screen message stops selling until a manager enters a new pairing code; unsent sales are kept and sent after pairing.","pros":["Nobody keeps selling on a till the store thinks is gone","Clear next step for staff","Unsent sales are never lost"],"cons":["Stops selling on that till until a manager comes"],"mock":mock(block,"Till 2 after it was removed in the back office: selling is paused until it is paired again"),"sub":[]},
   {"id":"b","name":"Keep selling with a red warning","summary":"Selling continues standalone; a red bar explains the till was removed and offers \"Pair again\".","pros":["Selling never stops"],"cons":["Sales pile up on a till the back office no longer lists","A removed (e.g. stolen) till could keep issuing invoices"],"mock":mock(banner,"Till 2 after it was removed: still selling, with a red bar"),"sub":[]},
   {"id":"c","name":"Keep today's behaviour","summary":"Keep retrying quietly with the normal offline bar.","pros":["No work"],"cons":["Staff can't tell why sales aren't arriving","Problem found only at Z reading or by head office"],"mock":mock(quiet,"Till 2 after it was removed: looks like an ordinary internet outage"),"sub":[]}]},
 {"id":"d-printer-private","area":"Round 7 · Release 1 · Store setup","question":"How do we stop printers being set up with an address the print helper can't reach?",
  "why":"For safety the print helper only sends to printers on the store's own network (addresses like 192.168.x.x). A printer saved with any other address works through the hub but silently fails when the hub is down. I recommend A: catch it when the printer is saved.",
  "recommended":"a","options":[
   {"id":"a","name":"Back office refuses it","summary":"The printer form only accepts local-network addresses and explains why.","pros":["The mistake can't be saved","Same rule in back office, hub and helper"],"cons":["A store with an unusual network setup needs our team to help"],"sub":[]},
   {"id":"b","name":"Back office warns but allows","summary":"Shows a warning that backup printing won't work for that printer, but saves it.","pros":["Flexible for odd setups"],"cons":["Warnings get clicked past; the gap shows up during an outage"],"sub":[]},
   {"id":"c","name":"Hub checks at start-up","summary":"The hub reports bad printer addresses on its status page and to head office.","pros":["Catches printers changed outside the back office"],"cons":["Found after the fact, not when it's set up"],"sub":[]}]},
 {"id":"d-mac-tills","area":"Round 7 · Release 1 · Store setup","question":"Can Macs and Chromebooks be used as tills?",
  "why":"Round 4 chose Windows/Linux PCs and Android tablets, each with the print helper. Macs and Chromebooks are refused today because there is no print helper for them, so they couldn't print while the hub is down. I recommend A for release 1: owners asking for a Mac can use it as a back-office machine.",
  "recommended":"a","options":[
   {"id":"a","name":"Not in release 1","summary":"Keep refusing them as tills; they can still run the back office.","pros":["No new helper to build, sign and support","Printing during a hub outage works on every till"],"cons":["Some owners already have a MacBook or iPad at the counter"],"sub":[]},
   {"id":"b","name":"Allow Macs, build a macOS helper","summary":"Add a signed macOS print helper; Chromebooks stay refused.","pros":["Covers the most common \"we already own one\" case"],"cons":["Needs an Apple developer account and notarisation","Another platform to test every release"],"sub":[]},
   {"id":"c","name":"Allow them without backup printing","summary":"Macs and Chromebooks can sell, but only print while the hub is up.","pros":["Works on any device now"],"cons":["During a hub outage those tills can't print invoices, which the BIR requires per sale"],"sub":[]}]},
]
b["decisions"] = r7 + b["decisions"]
b["board"]["round"] = 7
b["board"]["intro"] = "Release 1 is built and tested end to end. Round 7 has four questions the whole-system test turned up. Everything decided earlier is kept below."
json.dump(b, open("board-r7.json","w"), ensure_ascii=False)
print("ok")
