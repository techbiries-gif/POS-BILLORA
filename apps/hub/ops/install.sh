#!/usr/bin/env bash
# POS Hub installer. Usage:
#   install.sh <bundle.tar.zst> [--no-systemd] [--no-users] [--root DIR] [--pubkey PEM]
# The detached signature must sit next to the bundle as <bundle>.sig.
#   --no-systemd  skip apt, chrony, ufw and systemctl (unit files are still copied)
#   --no-users    skip useradd/chown (testing on machines without the poshub user)
#   --root DIR    prefix every path (for tests / staging)
#   --pubkey PEM  verify against this ed25519 public key instead of the embedded one
# Env: OPENSSL=/path/to/openssl3 (needs OpenSSL 3 for ed25519 `pkeyutl -rawin`;
#      macOS /usr/bin/openssl is LibreSSL and cannot, use Homebrew openssl@3).
# Safe to re-run: an already-installed version changes nothing.
set -euo pipefail

# Public half of the release-signing key. DEVELOPMENT PLACEHOLDER: keep in sync with
# ops/release-key.ts; replace with the CI signing key before the first real release.
EMBEDDED_PUBKEY='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAWdqkPg32NM2ZQsSfOsvxmACOY4x7bTn0r4Pv+mBghwE=
-----END PUBLIC KEY-----'

die() { echo "install.sh: $*" >&2; exit 1; }
log() { echo "install.sh: $*"; }

BUNDLE=""; ROOT=""; PUBKEY=""; SYSTEMD=1; USERS=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-systemd) SYSTEMD=0 ;;
    --no-users) USERS=0 ;;
    --root) [ $# -ge 2 ] || die "--root needs a directory"; ROOT="${2%/}"; shift ;;
    --pubkey) [ $# -ge 2 ] || die "--pubkey needs a file"; PUBKEY="$2"; shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    -*) die "unknown option: $1" ;;
    *) [ -z "$BUNDLE" ] || die "only one bundle allowed"; BUNDLE="$1" ;;
  esac
  shift
done
[ -n "$BUNDLE" ] || die "usage: install.sh <bundle.tar.zst> [--no-systemd] [--no-users] [--root DIR] [--pubkey PEM]"
[ -f "$BUNDLE" ] || die "bundle not found: $BUNDLE"
SIG="$BUNDLE.sig"
[ -f "$SIG" ] || die "signature not found: $SIG"

if [ "$SYSTEMD" = 1 ] && [ "$(id -u)" != 0 ]; then die "run as root (sudo)"; fi

OPENSSL="${OPENSSL:-openssl}"
for t in "$OPENSSL" zstd tar sed; do command -v "$t" >/dev/null 2>&1 || die "missing required tool: $t"; done

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

# ---- 1. verify the signature BEFORE touching anything (ed25519 over sha256(bundle)) ----
if [ -z "$PUBKEY" ]; then PUBKEY="$TMP/release.pub"; printf '%s\n' "$EMBEDDED_PUBKEY" > "$PUBKEY"; fi
[ -f "$PUBKEY" ] || die "public key not found: $PUBKEY"
"$OPENSSL" dgst -sha256 -binary "$BUNDLE" > "$TMP/digest"
"$OPENSSL" base64 -d -A -in "$SIG" -out "$TMP/sig.bin" 2>/dev/null || die "signature file is not base64"
if ! "$OPENSSL" pkeyutl -verify -pubin -inkey "$PUBKEY" -rawin -in "$TMP/digest" -sigfile "$TMP/sig.bin" >/dev/null 2>&1; then
  die "signature check FAILED; refusing to install (wrong key, corrupt download, or OpenSSL < 3: set OPENSSL=)"
fi
log "signature OK"

# ---- 2. read the version from manifest.json without unpacking ----
# No node exists on a fresh hub, and the bundle's node is unverified code until we have
# decided to trust it; the signature already covers the manifest, so a sed over the top-level
# (2-space indented) "version" line is enough. Strictly validated before use in a path.
manifest() { zstd -dc "$BUNDLE" | tar -xOf - "$1" 2>/dev/null; }
MANIFEST="$(manifest ./manifest.json || true)"
[ -n "$MANIFEST" ] || MANIFEST="$(manifest manifest.json || true)"
[ -n "$MANIFEST" ] || die "bundle has no manifest.json"
VERSION="$(printf '%s\n' "$MANIFEST" | sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' | head -n 1)"
case "$VERSION" in ''|*[!0-9A-Za-z._+-]*|.*) die "bad version in manifest: '$VERSION'" ;; esac

OPT="$ROOT/opt/pos-hub"; REL="$OPT/releases/$VERSION"; DATA="$ROOT/var/lib/pos-hub"; ETC="$ROOT/etc/pos-hub"
UNITDIR="$ROOT/etc/systemd/system"

# ---- 3. user ----
if [ "$USERS" = 1 ] && ! id poshub >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/pos-hub --no-create-home --shell /usr/sbin/nologin poshub
  log "created user poshub"
fi

# ---- 4. directories ----
mkdir -p "$OPT/releases" "$ETC" "$DATA"
chmod 0755 "$OPT" "$OPT/releases" "$ETC"
chmod 0700 "$DATA"
if [ "$USERS" = 1 ]; then
  chown poshub:poshub "$DATA"
  chown root:root "$OPT" "$OPT/releases" "$ETC"
fi

# ---- 5. release ----
if [ -f "$REL/manifest.json" ]; then
  log "version $VERSION already installed"
else
  STAGE="$OPT/releases/.incoming-$VERSION"
  rm -rf "$STAGE"; mkdir -p "$STAGE"
  zstd -dc "$BUNDLE" | tar -xf - -C "$STAGE" || { rm -rf "$STAGE"; die "extract failed"; }
  [ -f "$STAGE/manifest.json" ] || { rm -rf "$STAGE"; die "extracted bundle has no manifest.json"; }
  chmod 0755 "$STAGE"
  rm -rf "$REL"
  mv "$STAGE" "$REL"
  log "installed version $VERSION"
fi

# current -> releases/<ver> (atomic swap; skipped if already right)
if [ "$(readlink "$OPT/current" 2>/dev/null || true)" != "releases/$VERSION" ]; then
  ln -sfn "releases/$VERSION" "$OPT/.current.new"
  # GNU mv -T renames over the link atomically; BSD/macOS mv -h is the equivalent.
  mv -fT "$OPT/.current.new" "$OPT/current" 2>/dev/null \
    || mv -fh "$OPT/.current.new" "$OPT/current" 2>/dev/null \
    || { rm -f "$OPT/current"; mv "$OPT/.current.new" "$OPT/current"; }
  log "current -> releases/$VERSION"
fi

# ---- 6. config (never overwritten) ----
if [ ! -e "$ETC/hub.json" ]; then
  printf '{}\n' > "$ETC/hub.json"; chmod 0644 "$ETC/hub.json"
  log "wrote default $ETC/hub.json (pairing fills in the hub section)"
fi

# ---- 7. systemd units ----
UNITSRC=""
for d in "$REL/systemd" "$REL/app/ops/systemd"; do
  if [ -d "$d" ]; then UNITSRC="$d"; break; fi
done
if [ -z "$UNITSRC" ]; then
  log "WARNING: bundle contains no systemd unit files (looked in systemd/ and app/ops/systemd/); units not installed"
else
  mkdir -p "$UNITDIR"
  for u in pos-hub.service pos-hub-updater.service pos-hub-updater.timer pos-hub-snapshot.service pos-hub-snapshot.timer; do
    if [ ! -f "$UNITSRC/$u" ]; then log "WARNING: unit $u missing from bundle"; continue; fi
    if ! cmp -s "$UNITSRC/$u" "$UNITDIR/$u" 2>/dev/null; then
      cp "$UNITSRC/$u" "$UNITDIR/$u"; chmod 0644 "$UNITDIR/$u"; log "installed unit $u"
    fi
  done
fi

# ---- 8. system services, firewall ----
if [ "$SYSTEMD" = 1 ]; then
  if ! command -v chronyd >/dev/null 2>&1 || ! command -v ufw >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y chrony ufw
  fi
  # LAN-only: web (80/443) and SSH (22) from RFC1918 ranges; everything else inbound denied.
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    ufw allow from "$net" to any port 80,443 proto tcp >/dev/null
    ufw allow from "$net" to any port 22 proto tcp >/dev/null
  done
  ufw --force enable >/dev/null
  systemctl daemon-reload
  systemctl enable --now chrony
  systemctl enable --now pos-hub.service pos-hub-updater.timer pos-hub-snapshot.timer
  log "services enabled"
else
  log "--no-systemd: skipped apt, chrony, ufw and systemctl"
fi

cat <<'NOTE'
install.sh: NOTE (manual, not changed automatically): on the hub's ext4 data filesystem add
  the mount option commit=5 in /etc/fstab (e.g. "defaults,commit=5") so the journal is flushed
  to disk at least every 5 seconds, then reboot. See apps/hub/docs/hub-install.md.
install.sh: done. Next: pos-hub pair <claimCode>
NOTE
