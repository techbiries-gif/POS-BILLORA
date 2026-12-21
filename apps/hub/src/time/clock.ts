import { execFile } from 'node:child_process';

/** Runs `timedatectl` and returns its stdout. Rejects where timedatectl is missing (e.g. macOS). */
export const timedatectl = (): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      'timedatectl',
      ['show', '-p', 'NTPSynchronized', '--value'],
      { timeout: 3000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });

/** Cached clock-sync probe: true only when the probe output is exactly `yes`. Never rejects. */
export const makeClockProbe = (
  run: () => Promise<string> = timedatectl,
  ttlMs = 60_000,
  now: () => number = Date.now,
): (() => Promise<boolean>) => {
  let cached: { at: number; value: boolean } | undefined;
  return async () => {
    if (cached && now() - cached.at < ttlMs) return cached.value;
    let value = false;
    try {
      value = (await run()).trim() === 'yes';
    } catch {
      value = false;
    }
    cached = { at: now(), value };
    return value;
  };
};
