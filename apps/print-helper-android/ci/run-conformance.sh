#!/usr/bin/env bash
# Runs the TypeScript conformance suite against the debug APK on a running emulator/device.
# Used by .github/workflows/print-helper-android.yml; also usable locally (see README).
#
# The printer simulator runs on the host; from the emulator the host's loopback is 10.0.2.2,
# which is RFC 1918 (10/8) so the helper's private-host rule accepts it.
set -euo pipefail

APK="${APK:-apps/print-helper-android/app/build/outputs/apk/debug/app-debug.apk}"
PKG=com.posbase.printhelper

adb wait-for-device
adb install -r -g "$APK"
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS || true
adb forward tcp:9123 tcp:9123

# The service is not exported; the launcher activity starts it when given autostart=true.
adb shell am start -n "$PKG/.MainActivity" --ez autostart true

for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:9123/v1/hello >/dev/null 2>&1; then
    echo "helper is up"
    break
  fi
  if [ "$i" = 30 ]; then
    echo "helper did not come up on 127.0.0.1:9123" >&2
    adb logcat -d -s PosPrintHelper:* AndroidRuntime:E | tail -50 >&2 || true
    exit 1
  fi
  sleep 1
done

export HELPER_URL=http://127.0.0.1:9123
export PRINTER_HOST_FOR_HELPER=10.0.2.2
export HELPER_HUB_ORIGIN=https://h-ci.hub.example.invalid
corepack pnpm --filter @pos-base/print-helper conformance
