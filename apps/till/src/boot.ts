import type { BusinessId, EventId, StoreId, TillId } from './core';
import { createJournal, setJournal } from './db/journal';
import { tillDb } from './db/instance';
import { acquireTillLock, requestPersistentStorage } from './db/singleTab';
import { loadNeedsRepair } from './device/repair';
import { getDevice, type DeviceIdentity } from './device/pairing';
import { BLOCKING_MESSAGES, raiseBlockingError } from './screens/blockingError';
import { uuidv7 } from './ids';
import { configureHub } from './sync/hubClient';
import { connectivity } from './sync/connectivity';
import { setOutboxDb, startOutbox } from './sync/outbox';
import { getMasterData, startMasterDataSync } from './sync/masterData';
import { startSealer } from './retire/seal';
import { startPrinting } from './print/printer';

export type BootResult =
  { kind: 'blocked' } | { kind: 'unpaired' } | { kind: 'ready'; device: DeviceIdentity };

/** Store's fixed business-day cut-off from cached master data (decided round 3); '05:00' only before the first download. */
let cutoffProvider: () => string = () => getMasterData()?.store.businessDayCutoff ?? '05:00';
export const setCutoffProvider = (fn: () => string): void => {
  cutoffProvider = fn;
};

/** Create the journal for a paired device, verify + fold it, point the hub client at it, start polling. */
export async function startTill(device: DeviceIdentity): Promise<void> {
  const j = createJournal(tillDb(), {
    identity: () => ({
      businessId: device.businessId as BusinessId,
      storeId: device.storeId as StoreId,
      tillId: device.tillId as TillId,
    }),
    cutoff: () => cutoffProvider(),
    now: () => new Date(),
    newEventId: () => uuidv7() as EventId,
  });
  setJournal(j);
  await j.verifyJournalAtBoot();
  await j.load();
  // The till is served by the hub, so the page origin IS the hub (same-origin, no CORS).
  configureHub(location.origin, device.tillToken);
  connectivity.start();
  setOutboxDb(tillDb());
  startOutbox();
  startMasterDataSync();
  startPrinting();
  stopSealer?.();
  stopSealer = startSealer();
}

let stopSealer: (() => void) | null = null;

let booting: Promise<BootResult> | null = null;

/** Idempotent (React StrictMode runs effects twice; the tab lock can only be taken once). */
export function boot(): Promise<BootResult> {
  booting ??= (async (): Promise<BootResult> => {
    if ((await acquireTillLock()) === 'held-elsewhere') {
      raiseBlockingError(BLOCKING_MESSAGES.tabHeld);
      return { kind: 'blocked' };
    }
    await requestPersistentStorage();
    const device = await getDevice();
    if (device === null) return { kind: 'unpaired' };
    await loadNeedsRepair().catch(() => false);
    try {
      await startTill(device);
    } catch {
      // verifyJournalAtBoot already raised the blocking error
      return { kind: 'blocked' };
    }
    return { kind: 'ready', device };
  })();
  return booting;
}

/** Test hook: forget the memoised boot. */
export const resetBootForTests = (): void => {
  booting = null;
};
