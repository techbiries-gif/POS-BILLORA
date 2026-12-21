/**
 * Calculates exponential backoff delay with full jitter.
 * @param attempt - The attempt number (0-indexed). Must be a non-negative integer.
 * @param rand - Random number generator returning value in [0, 1). Defaults to Math.random.
 * @param baseMs - Base delay in milliseconds. Defaults to 1000.
 * @param capMs - Maximum delay cap in milliseconds. Defaults to 300_000.
 * @returns The next delay in milliseconds as a number.
 * @throws {RangeError} If attempt is negative, non-integer, NaN, or Infinity.
 */
export function nextDelayMs(
  attempt: number,
  rand: () => number = Math.random,
  baseMs: number = 1000,
  capMs: number = 300_000,
): number {
  // Validate attempt: must be non-negative integer
  if (!Number.isInteger(attempt) || attempt < 0 || !Number.isFinite(attempt)) {
    throw new RangeError(`attempt must be a non-negative integer, got ${attempt}`);
  }

  // Full jitter exponential backoff: rand() * min(capMs, baseMs * 2 ** attempt)
  const exponentialDelay = baseMs * 2 ** attempt;
  const cappedDelay = Math.min(capMs, exponentialDelay);
  const result = rand() * cappedDelay;

  // Ensure result is a finite number (should always be true with valid inputs)
  return Number.isFinite(result) ? result : capMs * rand();
}
