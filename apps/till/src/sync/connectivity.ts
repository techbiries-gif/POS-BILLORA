/**
 * Hub connectivity state. Optimistic 'online' until two consecutive failures (failed probes or
 * failed hub calls); any success flips back. Polls every 10 s while online, 2 s -> 60 s backoff
 * while failing/standalone.
 */
import { useSyncExternalStore } from 'react';

export type ConnectivityState = 'online' | 'standalone';

export interface ConnectivitySnapshot {
  state: ConnectivityState;
  /** ms epoch of the last successful hub contact, or null */
  lastSeenAt: number | null;
  /** hub time minus local time (ms) at the last time probe, or null before any */
  clockSkewMs: number | null;
}

export interface ConnectivityDeps {
  /** Resolves with the hub's time on success, rejects on failure. */
  probe: () => Promise<{ now: string }>;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
}

export interface Connectivity {
  getSnapshot(): ConnectivitySnapshot;
  subscribe(fn: () => void): () => void;
  /** Called only when the state flips to 'online' / 'standalone'. */
  onChange(fn: (state: ConnectivityState) => void): () => void;
  /** Any successful hub call; pass the hub's `now` to refresh clock skew. */
  reportSeen(hubNowIso?: string): void;
  /** Any network-level failure talking to the hub. */
  reportFailure(): void;
  start(): void;
  stop(): void;
  /** Probe immediately (e.g. on the browser 'online' event or before a sync). */
  wake(): void;
  setProbe(probe: ConnectivityDeps['probe'] | null): void;
}

export const POLL_ONLINE_MS = 10_000;
export const BACKOFF_MIN_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;
const FAILURES_TO_STANDALONE = 2;

export function createConnectivity(deps: Partial<ConnectivityDeps> = {}): Connectivity {
  let probe: ConnectivityDeps['probe'] | null = deps.probe ?? null;
  const now = deps.now ?? ((): number => Date.now());
  const setT = deps.setTimeout ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearT =
    deps.clearTimeout ?? ((h: unknown): void => clearTimeout(h as ReturnType<typeof setTimeout>));

  let snap: ConnectivitySnapshot = { state: 'online', lastSeenAt: null, clockSkewMs: null };
  let failures = 0;
  let running = false;
  let timer: unknown = null;
  let inFlight = false;
  const listeners = new Set<() => void>();
  const changeListeners = new Set<(s: ConnectivityState) => void>();

  const set = (next: ConnectivitySnapshot): void => {
    const flipped = next.state !== snap.state;
    snap = next;
    for (const l of [...listeners]) l();
    if (flipped) for (const l of [...changeListeners]) l(next.state);
  };

  const delay = (): number =>
    failures === 0
      ? POLL_ONLINE_MS
      : Math.min(BACKOFF_MIN_MS * 2 ** (failures - 1), BACKOFF_MAX_MS);

  const schedule = (): void => {
    if (!running) return;
    if (timer !== null) clearT(timer);
    timer = setT(() => {
      timer = null;
      void tick();
    }, delay());
  };

  const reportSeen = (hubNowIso?: string): void => {
    failures = 0;
    const t = now();
    let skew = snap.clockSkewMs;
    if (hubNowIso !== undefined) {
      const hubMs = Date.parse(hubNowIso);
      if (!Number.isNaN(hubMs)) skew = hubMs - t;
    }
    set({ state: 'online', lastSeenAt: t, clockSkewMs: skew });
  };

  const reportFailure = (): void => {
    failures += 1;
    if (failures >= FAILURES_TO_STANDALONE && snap.state !== 'standalone') {
      set({ ...snap, state: 'standalone' });
    }
  };

  async function tick(): Promise<void> {
    if (inFlight || probe === null) {
      schedule();
      return;
    }
    inFlight = true;
    try {
      const res = await probe();
      reportSeen(res.now);
    } catch {
      reportFailure();
    } finally {
      inFlight = false;
    }
    schedule();
  }

  return {
    getSnapshot: () => snap,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    onChange(fn) {
      changeListeners.add(fn);
      return () => void changeListeners.delete(fn);
    },
    reportSeen,
    reportFailure,
    start() {
      if (running) return;
      running = true;
      schedule();
    },
    stop() {
      running = false;
      if (timer !== null) clearT(timer);
      timer = null;
    },
    wake() {
      if (timer !== null) clearT(timer);
      timer = null;
      void tick();
    },
    setProbe(p) {
      probe = p;
    },
  };
}

/** Default app-wide instance. Wired to the hub client by `configureHub()` in hubClient.ts. */
export const connectivity: Connectivity = createConnectivity();

export function useConnectivity(c: Connectivity = connectivity): ConnectivitySnapshot {
  return useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
}
