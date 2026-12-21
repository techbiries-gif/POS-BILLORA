/**
 * Master-data cache. The till holds exactly one core `MasterDataSnapshot`, stored in the `master` table as a
 * single row `{ key: 'snapshot', value: { version, snapshot } }` written with one put (atomic).
 *
 * `get()` returns the SAME object reference until a newer version is accepted (no cloning on read). The
 * cartStore (Task 11) keeps that reference for an open cart, so a mid-sale refresh never changes an open
 * bill; the next cart picks up the new snapshot.
 *
 * Failure policy: hub unreachable / no client / 304 -> keep the cache silently; a snapshot failing core
 * `validateMasterData` (or a contract-level rejection by the hub client) -> console.warn, keep the old one.
 */
import { useSyncExternalStore } from 'react';
import { validateMasterData, type MasterDataSnapshot } from '../core';
import type { TillDb } from '../db/schema';
import { tillDb } from '../db/instance';
import { connectivity as defaultConnectivity, type Connectivity } from './connectivity';
import { HubError, HubUnreachable, hubClient, type HubClient } from './hubClient';

export const MASTER_REFRESH_MS = 5 * 60_000;
const ROW_KEY = 'snapshot';

interface StoredMaster {
  version: number;
  snapshot: MasterDataSnapshot;
}

export interface MasterDataDeps {
  db: TillDb;
  /** Current hub client, or null when the till is not paired / hub not configured. */
  client: () => HubClient | null;
  connectivity?: Connectivity;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (h: unknown) => void;
}

export interface MasterData {
  /** Read the cached snapshot from the db into memory (null when empty/invalid). */
  load(): Promise<MasterDataSnapshot | null>;
  /** Fetch from the hub (If-newer via `since`); never throws. */
  refresh(): Promise<void>;
  /** Stable reference per version. */
  get(): MasterDataSnapshot | null;
  subscribe(fn: () => void): () => void;
  /** Boot load + refresh, refresh on reconnect and every 5 min. Returns stop(). */
  start(): () => void;
}

export function createMasterData(deps: MasterDataDeps): MasterData {
  const { db } = deps;
  const conn = deps.connectivity ?? defaultConnectivity;
  const setI = deps.setInterval ?? ((fn: () => void, ms: number): unknown => setInterval(fn, ms));
  const clearI =
    deps.clearInterval ??
    ((h: unknown): void => clearInterval(h as ReturnType<typeof setInterval>));

  let current: MasterDataSnapshot | null = null;
  let currentVersion: number | null = null;
  let refreshing: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const publish = (snapshot: MasterDataSnapshot, version: number): void => {
    current = snapshot;
    currentVersion = version;
    for (const l of [...listeners]) l();
  };

  async function load(): Promise<MasterDataSnapshot | null> {
    const row = await db.master.get(ROW_KEY);
    const stored = row?.value as StoredMaster | undefined;
    if (stored === undefined || typeof stored.version !== 'number') return current;
    const checked = validateMasterData(stored.snapshot);
    if (!checked.ok) {
      console.warn('Cached master data is invalid and was ignored', checked.errors);
      return current;
    }
    if (current === null || currentVersion === null || stored.version > currentVersion) {
      publish(checked.value, stored.version);
    }
    return current;
  }

  async function doRefresh(): Promise<void> {
    const client = deps.client();
    if (client === null) return;
    let res;
    try {
      res = await client.master(currentVersion ?? undefined);
    } catch (err) {
      if (err instanceof HubError) {
        console.warn('Hub master data rejected', err.status, err.issues ?? err.body);
      } else if (!(err instanceof HubUnreachable)) {
        console.warn('Master data refresh failed', err);
      }
      return;
    }
    if (res === 'not-modified') return;
    const checked = validateMasterData(res.snapshot);
    if (!checked.ok) {
      console.warn('Master data snapshot rejected', checked.errors);
      return;
    }
    if (currentVersion !== null && res.version <= currentVersion) return;
    const row: { key: string; value: StoredMaster } = {
      key: ROW_KEY,
      value: { version: res.version, snapshot: checked.value },
    };
    await db.master.put(row);
    publish(checked.value, res.version);
  }

  const refresh = (): Promise<void> => {
    refreshing ??= doRefresh()
      .catch((err: unknown) => console.warn('Master data refresh failed', err))
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };

  return {
    load,
    refresh,
    get: () => current,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    start() {
      let stopped = false;
      void load()
        .catch((err: unknown) => console.warn('Master data load failed', err))
        .then(() => (stopped ? undefined : refresh()));
      const offChange = conn.onChange((state) => {
        if (state === 'online') void refresh();
      });
      const timer = setI(() => void refresh(), MASTER_REFRESH_MS);
      return () => {
        stopped = true;
        offChange();
        clearI(timer);
      };
    },
  };
}

// ---- default app-wide instance --------------------------------------------------------------------------

let defaultMaster: MasterData | null = null;

const instance = (): MasterData => {
  defaultMaster ??= createMasterData({
    db: tillDb(),
    client: () => {
      try {
        return hubClient();
      } catch {
        return null;
      }
    },
  });
  return defaultMaster;
};

export const setMasterData = (m: MasterData | null): void => {
  defaultMaster = m;
};

export const refreshMasterData = (): Promise<void> => instance().refresh();
export const getMasterData = (): MasterDataSnapshot | null => instance().get();
export const subscribeMasterData = (fn: () => void): (() => void) => instance().subscribe(fn);
export const startMasterDataSync = (): (() => void) => instance().start();

/** The current snapshot, or null before the first successful download (show NoMasterDataScreen). */
export function useMasterData(): MasterDataSnapshot | null {
  const m = instance();
  return useSyncExternalStore(m.subscribe, m.get, m.get);
}
