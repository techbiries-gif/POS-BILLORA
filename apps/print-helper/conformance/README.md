# Print helper conformance suite

One Vitest suite, `helper.conformance.ts`, that checks any print helper (PC or Android) against the
HTTP contract: hello shape, CORS allow and deny, private-network preflight, print `ok` / `refuse` /
`paper_out` / `drop_mid_job`, duplicate and parallel `jobId`, non-private host refusal, bad bodies,
oversize body, unknown route, printer-status.

The suite starts a printer simulator on this machine (listening on all interfaces, because the helper
refuses loopback printer hosts) and drives the helper over HTTP. The printer is simulated; no real
printer is involved.

## Environment variables

| Variable                  | Meaning                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `HELPER_URL`              | Helper under test. Unset: the suite starts the TypeScript helper in-process on an ephemeral port.                                      |
| `HELPER_HUB_ORIGIN`       | An origin the helper accepts. Default `https://h-conf1.hub.example.invalid` (the helper's hub domain must be `example.invalid`).       |
| `PRINTER_HOST_FOR_HELPER` | Address the helper uses to reach the simulator. Default: this machine's first non-internal private IPv4. The suite fails fast if none. |
| `PRINTER_PORT`            | Fixed simulator port. Default: ephemeral.                                                                                              |

## Run it

All commands run from the repo root.

**In-process TypeScript helper (default, also what CI runs):**

```sh
corepack pnpm --filter @pos-base/print-helper conformance
```

**A running PC helper (dev run or built binary):**

```sh
POS_HELPER_PORT=9123 POS_HELPER_HUB_DOMAIN=example.invalid POS_HELPER_DATA_DIR=$(mktemp -d) \
  corepack pnpm --filter @pos-base/print-helper dev &
HELPER_URL=http://127.0.0.1:9123 corepack pnpm --filter @pos-base/print-helper conformance
```

A built binary needs the same hub domain (`example.invalid`) and a data directory it can write.

**Android emulator (acceptance test for the Android app):**

Install the app with hub domain `example.invalid` (the default), start it, then:

```sh
adb forward tcp:9123 tcp:9123
HELPER_URL=http://127.0.0.1:9123 PRINTER_HOST_FOR_HELPER=10.0.2.2 \
  corepack pnpm --filter @pos-base/print-helper conformance
```

`10.0.2.2` is the host machine as seen from the emulator, so the app prints to the simulator that the
suite starts on the host.

## Notes

- Tests run in sequence; the simulator mode is shared state.
- There is no blackhole case on purpose: it depends on the 10 s production write timeout.
- The helper must not have a loopback backdoor. The suite does not need one.
