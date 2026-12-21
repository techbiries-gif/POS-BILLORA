/**
 * Print helper client (loopback http://127.0.0.1:9123). Contract: docs/plans/2026-12-05-r1-print-helper.md.
 *
 * probe(): GET /v1/hello with a 1 s timeout ->
 *   present   valid hello and version >= the hub's minHelperVersion (when known)
 *   outdated  valid hello but version is lower than the minimum
 *   blocked   the request failed with a TypeError while Chrome's `local-network-access` permission is denied
 *   absent    anything else (nothing listening, timeout, not a helper)
 *
 * print(): a transport failure is retried once with the SAME jobId (the helper de-duplicates by jobId);
 * if it still fails nothing reached the printer through us, so it is reported as `failed` (safe to queue).
 */
import { useSyncExternalStore } from 'react';
import {
  HELPER_PORT,
  HelperHello,
  HelperPrintResult,
  PrinterStatusResult,
  type HelperPrintRequest,
  type PrinterStatusRequest,
  type HelperStatus,
} from '../contracts';

export type { HelperStatus };
export type HelperKnown = HelperStatus | 'unknown';

export const HELPER_BASE = `http://127.0.0.1:${HELPER_PORT}`;
export const HELLO_TIMEOUT_MS = 1_000;
export const HELPER_PRINT_TIMEOUT_MS = 15_000;
export const HELPER_PROBE_EVERY_MS = 60_000;

/** Numeric dotted-version compare: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Bytes -> base64 for HelperPrintRequest.bytesBase64. */
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

export interface HelperClientOptions {
  fetch?: typeof fetch;
  base?: string;
  /** The hub's minimum helper version from its last /v1/time, or null when not known yet. */
  minVersion: () => string | null;
  /** State of Chrome's local-network-access permission; null when unsupported. */
  permissionState?: () => Promise<PermissionState | null>;
}

export interface HelperClient {
  probe(): Promise<HelperStatus>;
  print(req: HelperPrintRequest): Promise<HelperPrintResult>;
  printerStatus(req: PrinterStatusRequest): Promise<PrinterStatusResult>;
  /** Result of the last probe ('unknown' before the first). */
  status(): HelperKnown;
  subscribe(fn: () => void): () => void;
}

class HelperRefused extends Error {}

const defaultPermissionState = async (): Promise<PermissionState | null> => {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions) return null;
    const r = await navigator.permissions.query({ name: 'local-network-access' as PermissionName });
    return r.state;
  } catch {
    return null; // unsupported permission name
  }
};

export function createHelperClient(opts: HelperClientOptions): HelperClient {
  const base = (opts.base ?? HELPER_BASE).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init));
  const permission = opts.permissionState ?? defaultPermissionState;
  let last: HelperKnown = 'unknown';
  const listeners = new Set<() => void>();
  const set = (s: HelperKnown): void => {
    if (s === last) return;
    last = s;
    for (const l of [...listeners]) l();
  };

  async function probe(): Promise<HelperStatus> {
    let status: HelperStatus;
    try {
      const res = await doFetch(`${base}/v1/hello`, {
        signal: AbortSignal.timeout(HELLO_TIMEOUT_MS),
      });
      const parsed = HelperHello.safeParse(res.ok ? await res.json() : null);
      if (!parsed.success) status = 'absent';
      else {
        const min = opts.minVersion();
        status =
          min !== null && compareVersions(parsed.data.version, min) < 0 ? 'outdated' : 'present';
      }
    } catch (e) {
      status = e instanceof TypeError && (await permission()) === 'denied' ? 'blocked' : 'absent';
    }
    set(status);
    return status;
  }

  async function post(path: string, body: unknown): Promise<unknown> {
    const res = await doFetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HELPER_PRINT_TIMEOUT_MS),
    });
    if (!res.ok) throw new HelperRefused(`helper ${res.status}`);
    return res.json();
  }

  return {
    probe,
    status: () => last,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async print(req) {
      const failed: HelperPrintResult = {
        jobId: req.jobId,
        status: 'failed',
        fault: 'offline',
        duplicate: false,
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const parsed = HelperPrintResult.safeParse(await post('/v1/print', req));
          return parsed.success ? parsed.data : failed;
        } catch (e) {
          // A refusal (4xx) is definite: nothing was printed, do not retry.
          if (e instanceof HelperRefused) return failed;
        }
      }
      return failed;
    },
    async printerStatus(req) {
      try {
        const parsed = PrinterStatusResult.safeParse(await post('/v1/printer-status', req));
        return parsed.success ? parsed.data : { ok: false, fault: 'unknown' };
      } catch {
        return { ok: false, fault: 'offline' };
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// App-wide instance + probing schedule
// ---------------------------------------------------------------------------------------------

let minHelperVersion: string | null = null;
/** Remember the hub's minimum helper version (from /v1/time). */
export const setMinHelperVersion = (v: string | null): void => {
  minHelperVersion = v;
};

export const helperClient: HelperClient = createHelperClient({
  minVersion: () => minHelperVersion,
});

export interface HelperProbeDeps {
  helper?: HelperClient;
  /** subscribe to hub online/standalone flips */
  onChange: (fn: (state: 'online' | 'standalone') => void) => () => void;
  /** refresh the minimum helper version from the hub (best effort) */
  refreshMinVersion?: () => Promise<void>;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (h: unknown) => void;
}

/** Probe now, when the till goes standalone, and every 60 s. Returns a stop function. */
export function startHelperProbe(deps: HelperProbeDeps): () => void {
  const helper = deps.helper ?? helperClient;
  const setI = deps.setInterval ?? ((fn: () => void, ms: number): unknown => setInterval(fn, ms));
  const clearI =
    deps.clearInterval ??
    ((h: unknown): void => clearInterval(h as ReturnType<typeof setInterval>));
  const run = (): void => {
    void (async () => {
      try {
        await deps.refreshMinVersion?.();
      } catch {
        /* hub down: keep the last known minimum */
      }
      await helper.probe();
    })();
  };
  run();
  const handle = setI(run, HELPER_PROBE_EVERY_MS);
  const off = deps.onChange((s) => {
    if (s === 'standalone') run();
  });
  return () => {
    clearI(handle);
    off();
  };
}

export function useHelperStatus(h: HelperClient = helperClient): HelperKnown {
  return useSyncExternalStore(h.subscribe, h.status, h.status);
}
