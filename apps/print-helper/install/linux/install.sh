#!/usr/bin/env bash
# Install the POS print helper for the current user (no root needed).
#   install.sh [--binary <path>] [--no-systemd] [--skip-verify]
# Safe to run again: files are only rewritten when their content changed.
set -euo pipefail

NAME=pos-print-helper
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BINARY=""
NO_SYSTEMD=0
SKIP_VERIFY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --binary) BINARY="${2:-}"; shift 2 ;;
    --no-systemd) NO_SYSTEMD=1; SKIP_VERIFY=1; shift ;;
    --skip-verify) SKIP_VERIFY=1; shift ;;
    -h|--help) sed -n '2,5p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$BINARY" ]; then
  for c in "$HERE/$NAME-linux-x64" "$HERE/$NAME" "$HERE/../../dist/$NAME-linux-x64"; do
    if [ -f "$c" ]; then BINARY="$c"; break; fi
  done
fi
if [ -z "$BINARY" ] || [ ! -f "$BINARY" ]; then
  echo "Helper binary not found. Pass --binary <path> (the downloaded $NAME-linux-x64)." >&2
  exit 1
fi

BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
DEST="$BIN_DIR/$NAME"
UNIT_DEST="$UNIT_DIR/$NAME.service"
mkdir -p "$BIN_DIR" "$UNIT_DIR"

# Copy only when the content differs; returns 0 if it changed something.
sync_file() { # src dest mode
  if [ -f "$2" ] && cmp -s "$1" "$2"; then
    chmod "$3" "$2"
    return 1
  fi
  cp "$1" "$2.new"
  chmod "$3" "$2.new"
  mv -f "$2.new" "$2" # atomic, also works while the old binary is running
  return 0
}

BIN_CHANGED=0
UNIT_CHANGED=0
if sync_file "$BINARY" "$DEST" 755; then BIN_CHANGED=1; fi
if sync_file "$HERE/$NAME.service" "$UNIT_DEST" 644; then UNIT_CHANGED=1; fi
echo "Binary: $DEST ($([ $BIN_CHANGED = 1 ] && echo updated || echo unchanged))"
echo "Unit:   $UNIT_DEST ($([ $UNIT_CHANGED = 1 ] && echo updated || echo unchanged))"

if [ "$NO_SYSTEMD" = 1 ]; then
  echo "--no-systemd: files only, service not enabled."
  exit 0
fi

if ! loginctl enable-linger "$USER" 2>/dev/null; then
  echo "WARNING: 'loginctl enable-linger' failed (your system may need administrator permission)." >&2
  echo "Without it the helper starts at login, not at boot. Ask an administrator to run:" >&2
  echo "  sudo loginctl enable-linger $USER" >&2
fi

[ "$UNIT_CHANGED" = 1 ] && systemctl --user daemon-reload
systemctl --user enable --now "$NAME.service"
[ "$BIN_CHANGED" = 1 ] && systemctl --user restart "$NAME.service"

if [ "$SKIP_VERIFY" = 1 ]; then exit 0; fi

for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:9123/v1/hello >/dev/null 2>&1; then
    echo "Helper is answering on http://127.0.0.1:9123/v1/hello"
    exit 0
  fi
  sleep 0.5
done
echo "ERROR: the helper did not answer /v1/hello within 10 seconds." >&2
echo "Check: systemctl --user status $NAME ; journalctl --user -u $NAME -n 50" >&2
exit 1
