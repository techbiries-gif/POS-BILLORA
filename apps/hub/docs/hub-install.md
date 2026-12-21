# Hub installation runbook (for the setup team)

The hub is the small Ubuntu 24.04 computer in the store that holds the till journal on the
local network. Stores do not install it themselves: our team sets it up. Follow the steps in
order. Do not skip the BIOS and router steps; most "the hub died after a power cut" and "the
tills cannot open the page" problems come from there.

You need: the hub PC, a network cable to the store router, the release bundle
(`pos-hub-<version>-linux-x64.tar.zst` and its `.sig`), the back office login for the store,
and the printer details (brand, IP address).

## Before you start

1. **BIOS: power on after power loss.** Enter the BIOS and set "Restore on AC Power Loss"
   (sometimes "After Power Failure" or "AC Back") to **Power On**. The hub then starts by
   itself when the store power returns.
2. **BIOS/OS: disable SSD power saving.** Turn off any SSD or SATA/NVMe "link power
   management" or "aggressive power saving" option in the BIOS. Aggressive sleep on the disk
   can cause stalls and write errors.
3. **Install Ubuntu Server 24.04** (minimal, with the OpenSSH server). Create the admin
   account for our team. Do not create store-staff accounts.
4. **Router: fixed addresses (DHCP reservation).** In the store router give the hub a fixed
   lease, and give every receipt printer a fixed lease too. Write the addresses down (hub and
   each printer). Never use "automatic" addresses for these: tills and printers must always
   find them at the same place.
5. **Router: DNS-rebinding exception.** The tills reach the hub at a name like
   `h-<hubid>.hub.<domain>` that points to the hub's private (192.168.x.x / 10.x.x.x)
   address. Many routers block that ("DNS rebinding protection"). Add an exception for
   `*.hub.<domain>` (or switch the protection off for the store network if the router has no
   per-domain exception). If you cannot, the till page will not load.
   - `<domain>` is **to be confirmed (Cloudflare, round 5)**. Until it is confirmed, use the
     placeholder the project lead gives you.

## Install the hub software

6. Copy the `.tar.zst` and `.tar.zst.sig` to the hub (same folder) and run, as root:

   ```
   sudo bash install.sh pos-hub-<version>-linux-x64.tar.zst
   ```

   The installer checks the signature first and stops with "signature check FAILED" if the
   bundle was damaged or is not ours. Then it creates the `poshub` user, `/opt/pos-hub`,
   `/var/lib/pos-hub` (private, 0700), `/etc/pos-hub`, installs and starts the services,
   turns on `chrony` (clock sync) and the firewall (web 80/443 and SSH 22 only from the store
   network; everything else inbound is blocked).
   It is safe to run again: a second run says "already installed" and changes nothing.
7. **Disk flush setting (manual, once).** Edit `/etc/fstab`, find the line for `/` (ext4) and
   change `defaults` to `defaults,commit=5`, then reboot. This makes the disk write out
   data at least every 5 seconds so a power cut loses as little as possible. The installer
   only reminds you; it does not edit `fstab`.
8. Check the clock: `chronyc tracking` should show a small offset. A wrong clock puts wrong
   times on receipts and readings.

## Pair the hub with the cloud

9. In the **back office**, open the store, choose **Add hub**, and copy the **claim code**.
10. On the hub run:

    ```
    sudo -u poshub /opt/pos-hub/current/bin/pos-hub pair <claimCode>
    ```

    It prints `hub paired: <hostname>`. The hub address is
    `https://h-<hubid>.hub.<domain>` (domain: **to be confirmed, Cloudflare, round 5**). Each
    claim code works once.
11. Restart to pick up the new settings: `sudo systemctl restart pos-hub`.

## Printers and tills

12. In the **back office**, add each receipt printer (name, fixed IP, port 9100, paper width
    42 or 48). Assign it to the till that uses it.
13. In the back office create a **pairing code** for each till.
14. On each till device open the hub address (`https://h-<hubid>.hub.<domain>`) in the
    browser, enter the pairing code, then sign in. The till downloads its master data from
    the hub.
15. **Print helper.** Each Windows PC and Android tablet that prints to a LAN printer needs
    the print helper. Follow `apps/print-helper/docs/install.md` (the files are served by the
    hub at `/downloads`). Print a test receipt from each till before you leave.

## Checks before you leave

- Open `https://h-<hubid>.hub.<domain>/hub` (status page): all green, last cloud sync recent.
- `sudo -u poshub /opt/pos-hub/current/bin/pos-hub status` shows the hub id and store.
- Pull the power plug, plug it back, wait 3 minutes: the hub comes back and the status page
  is green again.
- Make one test sale, print it, run an X reading, then check the first nightly snapshot the
  next day (see below).

## Data rules (BIR)

- **The hub never deletes journal events.** Nothing in the hub removes or edits the
  journal; corrections are new events. Do not delete files under `/var/lib/pos-hub`.
- **The cloud never deletes either.** Old data stays available for audit.
- A **nightly snapshot** (about 04:00) is sent to the cloud (`pos-hub-snapshot.timer`).
  Journal events are also sent continuously while the internet is up.

## Restore (hub PC replaced or disk died)

1. Install Ubuntu and the software exactly as above (steps 3 to 8). The data directory must
   be empty.
2. In the back office create a new claim code for the same hub.
3. Run `sudo -u poshub /opt/pos-hub/current/bin/pos-hub restore <claimCode>`. It pairs, then
   downloads the latest snapshot and checks the journal chain. It refuses if the database
   is not empty, and nothing is changed in that case.
4. Restart: `sudo systemctl restart pos-hub`.
5. **Re-pair every till** with a fresh pairing code from the back office (steps 13 and 14).
   Each till then sends anything newer than what the restored hub has.
6. Check the status page and print one test receipt per till.

## Troubleshooting

- **Status page:** `https://h-<hubid>.hub.<domain>/hub`.
- **Command line:** `/opt/pos-hub/current/bin/pos-hub status`.
- **Logs:** `journalctl -u pos-hub -e` (add `-f` to follow); snapshots:
  `journalctl -u pos-hub-snapshot`; updates: `journalctl -u pos-hub-updater`.
- **Service:** `systemctl status pos-hub`, restart with `sudo systemctl restart pos-hub`.
- **Page does not open on a till:** check the DNS-rebinding exception (step 5), then try the
  hub's fixed IP address directly. Check the firewall: `sudo ufw status`.
- **Clock wrong:** `chronyc tracking`; the hub needs internet for time at least occasionally.
- **Printer does not print:** check the printer's fixed IP is reachable from the hub
  (`ping <ip>`) and the print helper is running on that till's PC or tablet.
- **Installer says signature FAILED:** download the bundle and `.sig` again; if it still
  fails, do not install; tell the project lead.
- Developer note: on a Mac use `OPENSSL=/opt/homebrew/opt/openssl@3/bin/openssl` (the system
  openssl is LibreSSL and cannot check the signature).
