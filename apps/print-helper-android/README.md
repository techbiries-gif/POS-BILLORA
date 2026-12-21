# POS print helper (Android)

Small foreground-service app that serves the print helper HTTP contract on `http://127.0.0.1:9123`
for Android tablet tills (same contract as `apps/print-helper`, the PC helper). The origin and
private-host rules are shared with the TypeScript contract: Gradle copies
`apps/print-helper/contract/cases/*.json` onto the unit-test classpath (task `copySharedCases`).

Status: Task 8 (service, loopback server, origin rules, `GET /v1/hello`) and Task 9 (`POST /v1/print`,
`POST /v1/printer-status`: `PrintRequests` validation, `RawPrinter` sockets, `JobStore` idempotency in
`filesDir/jobs.json`, wired together by `PrintApi`). Same semantics as the PC helper.
Task 10 adds start on boot, staying alive, first-run prompts and the signed release APK (below).
None of the Android code has been compiled or run in the authoring environment (no JDK/Gradle/SDK); CI is the first build.

## Prerequisites

JDK 17, Android SDK 34 (set `sdk.dir` in `local.properties` or `ANDROID_HOME`), Gradle 8.9.

## Commands

```
gradle wrapper          # once, where Gradle exists (the wrapper jar is not committed)
./gradlew test          # JVM unit tests (JUnit 5, no emulator)
./gradlew assembleDebug # app/build/outputs/apk/debug
```

Build-time properties: `-PposHubDomain=example.ph` (default `example.invalid`). `versionName` is the
`version` of `apps/print-helper/package.json` (one version for PC and Android); `versionCode` is
major*10000 + minor*100 + patch. `-PposHelperVersion=x.y.z` overrides the version for experiments only.

## Staying alive (Task 10, Review Focus 4)

- `BootReceiver` starts `HelperService` on `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` (after an APK update). The app must
  have been opened once after installing, or Android sends it no broadcasts. `LOCKED_BOOT_COMPLETED` is not used: the
  service is not direct-boot aware. Foreground-service type `specialUse` is allowed from a boot receiver (the types
  Android 15 forbids there are dataSync, camera, mediaPlayback, phoneCall, mediaProjection and microphone).
- `START_STICKY`, plus `onTaskRemoved` schedules an inexact alarm 2 s later that starts the service again.
- `MainActivity` explains and asks, once each (flags in `SharedPreferences` `first_run_prompts`, rules in
  `FirstRunPrompts`), for the notification permission (Android 13+) and "ignore battery optimisations".
- Tests: `app/src/androidTest/.../ServiceLifecycleTest.kt` (`./gradlew connectedDebugAndroidTest` on an emulator) covers
  hello after start, the service surviving task removal and a Recents swipe, and the prompt shown once.
  `ci/reboot-check.sh` covers the reboot (`adb reboot`, then hello within 60 s of `sys.boot_completed` without opening
  the app). `ci/run-device-tests.sh` runs both; CI job `device-tests`.

## Release APK

```
export POS_ANDROID_KEYSTORE=/path/to/release.jks POS_ANDROID_KEYSTORE_PASSWORD=... POS_ANDROID_KEY_ALIAS=... POS_ANDROID_KEY_PASSWORD=...
./gradlew assembleRelease releaseApk -PposHubDomain=<hub domain> -PposRequireSigned=true
node ci/add-apk-to-manifest.mjs     # adds { platform: 'android', file, sha256, size } to apps/print-helper/dist/manifest.json
```

R8 is on (`proguard-rules.pro` keeps NanoHTTPD). Without the four signing settings the APK is unsigned
(`app-release-unsigned.apk`, not installable) and `-PposRequireSigned=true` fails the build. `releaseApk` copies it to
`apps/print-helper/dist/pos-print-helper.apk` without touching other files in `dist/`. The manifest script creates
`manifest.json` (version from `package.json`, `hubDomain` from `POS_HUB_DOMAIN`, `nodeVersion` null) when the PC build
has not produced one, and refuses a manifest whose version differs from `package.json`. Test it: `node --test ci/add-apk-to-manifest.test.mjs`.

CI job `release` (tags `print-helper-v*` or manual run) needs secrets `POS_ANDROID_KEYSTORE_BASE64` (the keystore, base64),
`POS_ANDROID_KEYSTORE_PASSWORD`, `POS_ANDROID_KEY_ALIAS`, `POS_ANDROID_KEY_PASSWORD` and variable `POS_HUB_DOMAIN`; a tag build
fails when any is missing. It uploads artifact `print-helper-android-release` (APK + manifest). Hub Task 23 should merge this
manifest entry with the PC job's `manifest.json` (same `files` array format).

## Running the TypeScript conformance suite against an emulator

The Android app must pass the same suite as the PC helper (`pnpm --filter @pos-base/print-helper conformance`).
CI does this in `.github/workflows/print-helper-android.yml` (API 34 x86_64 emulator). Locally, with an emulator
running and the APK built with `-PposHubDomain=example.invalid`:

```
./apps/print-helper-android/ci/run-conformance.sh   # from the repo root
```

It installs the APK, starts the service (`adb shell am start -n com.posbase.printhelper/.MainActivity --ez autostart true`;
the service itself is not exported), runs `adb forward tcp:9123 tcp:9123`, then runs the suite with
`HELPER_URL=http://127.0.0.1:9123`, `PRINTER_HOST_FOR_HELPER=10.0.2.2` (the emulator's name for the host; it is in
10/8 so the private-host rule accepts it) and `HELPER_HUB_ORIGIN=https://h-ci.hub.example.invalid`. The suite starts
the printer simulator on the host.
