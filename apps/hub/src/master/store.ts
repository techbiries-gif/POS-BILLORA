import { tillStatus, validateStoreMasterData } from '@pos-base/core';
import type { PrinterRecord, StaffUser, StoreMasterData, TillRegistration } from '@pos-base/core';
import type { Db } from '../db/open.js';

export const KEEP_SNAPSHOTS = 10;

interface Cached {
  version: number;
  value: StoreMasterData;
}
const cache = new WeakMap<Db, Cached>();

export type SaveResult = { ok: true; applied: boolean } | { ok: false; errors: string[] };

const currentVersion = (db: Db): number | null => {
  const row = db.prepare('SELECT MAX(version) AS v FROM master_snapshots').get() as
    { v: number | null } | undefined;
  return row?.v ?? null;
};

/** Validates and stores a pulled snapshot. Versions never go backwards: version <= latest is a no-op. */
export const saveStoreMaster = (db: Db, m: StoreMasterData, now: Date): SaveResult => {
  const checked = validateStoreMasterData(m);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const value = checked.value;
  const apply = db.transaction((): boolean => {
    const cur = currentVersion(db);
    if (cur !== null && value.version <= cur) return false;
    db.prepare('INSERT INTO master_snapshots (version, body, received_at) VALUES (?, ?, ?)').run(
      value.version,
      JSON.stringify(value),
      now.toISOString(),
    );
    db.prepare(
      `DELETE FROM master_snapshots WHERE version NOT IN
         (SELECT version FROM master_snapshots ORDER BY version DESC LIMIT ?)`,
    ).run(KEEP_SNAPSHOTS);
    return true;
  });
  const applied = apply();
  if (applied) cache.set(db, { version: value.version, value });
  return { ok: true, applied };
};

export const latestStoreMaster = (db: Db): StoreMasterData | null => {
  const version = currentVersion(db);
  if (version === null) return null;
  const hit = cache.get(db);
  if (hit && hit.version === version) return hit.value;
  const row = db.prepare('SELECT body FROM master_snapshots WHERE version = ?').get(version) as {
    body: string;
  };
  const value = JSON.parse(row.body) as StoreMasterData;
  cache.set(db, { version, value });
  return value;
};

export const getTill = (db: Db, id: string): TillRegistration | undefined =>
  latestStoreMaster(db)?.tills.find((t) => t.id === id);

export const printerForTill = (db: Db, tillId: string): PrinterRecord | undefined => {
  const m = latestStoreMaster(db);
  const till = m?.tills.find((t) => t.id === tillId);
  if (!m || !till || till.receiptPrinterId === null) return undefined;
  return m.printers.find((p) => p.id === till.receiptPrinterId);
};

export const getUser = (db: Db, id: string): StaffUser | undefined =>
  latestStoreMaster(db)?.users.find((u) => u.id === id);

export const pairingEntries = (db: Db): StoreMasterData['tillPairing'] =>
  latestStoreMaster(db)?.tillPairing ?? [];

/** Retired tills are refused; `retiring` behaves like active. A cleared `active` flag always means retired. */
export const isTillRetired = (till: TillRegistration): boolean =>
  !till.active || tillStatus(till) === 'retired';
