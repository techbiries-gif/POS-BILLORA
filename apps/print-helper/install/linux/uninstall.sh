#!/usr/bin/env bash
# Remove the POS print helper service and binary. Logs are kept
# (~/.local/state/pos-print-helper). Safe to run when already removed.
#   uninstall.sh [--no-systemd]
set -euo pipefail

NAME=pos-print-helper
NO_SYSTEMD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-systemd) NO_SYSTEMD=1; shift ;;
    -h|--help) sed -n '2,4p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

UNIT="$HOME/.config/systemd/user/$NAME.service"

if [ "$NO_SYSTEMD" = 0 ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now "$NAME.service" 2>/dev/null || true
fi

rm -f "$UNIT" "$HOME/.local/bin/$NAME"

if [ "$NO_SYSTEMD" = 0 ] && command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload 2>/dev/null || true
fi

echo "Removed $NAME. Logs kept in $HOME/.local/state/$NAME/logs"
