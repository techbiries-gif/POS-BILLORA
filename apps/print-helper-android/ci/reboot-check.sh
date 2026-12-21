#!/usr/bin/env bash
# Review Focus 4: after the device reboots, the helper answers GET /v1/hello within 60 s of boot
# completing, WITHOUT the app being opened. Needs a running emulator/device. Cannot be an
# instrumentation test because the test process dies with the reboot.
#
# Android only delivers BOOT_COMPLETED to an app that has been started at least once since install,
# so the script launches the app once BEFORE the reboot (as a person would after installing) and never after.
set -euo pipefail

APK="${APK:-apps/print-helper-android/app/build/outputs/apk/debug/app-debug.apk}"
PKG=com.posbase.printhelper
BOOT_WAIT_S="${BOOT_WAIT_S:-180}"
HELLO_WAIT_S="${HELLO_WAIT_S:-60}"

hello() { curl -fsS --max-time 2 http://127.0.0.1:9123/v1/hello >/dev/null 2>&1; }

adb wait-for-device
if ! adb shell pm path "$PKG" | grep -q package:; then
  adb install -r -g "$APK"
fi
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true

# Setup (before the reboot): open the app once so Android lifts the "stopped" state, and confirm it runs.
adb forward tcp:9123 tcp:9123
adb shell am start -n "$PKG/.MainActivity" --ez autostart true
for i in $(seq 1 30); do
  if hello; then break; fi
  if [ "$i" = 30 ]; then
    echo "helper did not start before the reboot" >&2
    exit 1
  fi
  sleep 1
done
echo "helper up before reboot; rebooting"

adb reboot
sleep 10 # let the device actually go down so wait-for-device and sys.boot_completed are not stale
adb wait-for-device

for i in $(seq 1 "$BOOT_WAIT_S"); do
  if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then break; fi
  if [ "$i" = "$BOOT_WAIT_S" ]; then
    echo "device did not finish booting in ${BOOT_WAIT_S}s" >&2
    exit 1
  fi
  sleep 1
done
echo "boot completed; the app is NOT launched from here on"

adb forward tcp:9123 tcp:9123 # forwards do not survive a reboot
start=$(date +%s)
while true; do
  if hello; then
    echo "helper answered $(( $(date +%s) - start )) s after boot completed"
    exit 0
  fi
  if [ $(( $(date +%s) - start )) -ge "$HELLO_WAIT_S" ]; then
    echo "helper did not answer within ${HELLO_WAIT_S}s of boot completing" >&2
    adb logcat -d -s PosPrintHelper:* AndroidRuntime:E ActivityManager:W | tail -60 >&2 || true
    exit 1
  fi
  sleep 2
done
