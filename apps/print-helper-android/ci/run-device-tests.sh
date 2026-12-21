#!/usr/bin/env bash
# Runs on a booted emulator (CI: reactivecircus/android-emulator-runner): the instrumentation tests
# (service survives task removal, prompts shown once), then the reboot check (start on boot).
# Paths are resolved from this file, so it can run from anywhere.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app_dir="$here/.."

(cd "$app_dir" && ./gradlew connectedDebugAndroidTest -PposHubDomain=example.invalid)

# connectedDebugAndroidTest uninstalls the app afterwards; the reboot check installs it again.
APK="$app_dir/app/build/outputs/apk/debug/app-debug.apk" "$here/reboot-check.sh"
