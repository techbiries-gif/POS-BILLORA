/**
 * "This till needs to be paired again": a PERSISTED flag (on the `device` row, so a reload still shows the
 * block) plus an in-memory external store for React and the outbox.
 *
 * It is set when any authenticated hub call is refused as `revoked` / `wrong_till` / `unauthorized`
 * (one hook in hubClient). While set, selling is blocked and the outbox stops retrying; every journal
 * event and outbox row stays exactly as it was. It is cleared only by a successful re-pair of the SAME till.
 */
import { useSyncExternalStore } from 'react';
import { tillDb } from '../db/instance';
import type { TillDb } from '../db/schema';
import { MAX_RESUME_CHAIN } from '../contracts';

let needs = false;
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((l) => l());

export const getNeedsRepair = (): boolean => needs;
export const subscribeNeedsRepair = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useNeedsRepair = (): boolean =>
  useSyncExternalStore(subscribeNeedsRepair, getNeedsRepair, getNeedsRepair);

/** Set the flag (memory first, so selling stops at once) and persist it on the device row. */
export async function flagNeedsRepair(db?: TillDb): Promise<void> {
  const was = needs;
  needs = true;
  if (!was) emit();
  try {
    const d = db ?? tillDb();
    await d.transaction('rw', d.device, async () => {
      const row = await d.device.get('self');
      if (row !== undefined && row.needsRepair !== true)
        await d.device.put({ ...row, needsRepair: true });
    });
  } catch {
    /* memory flag still blocks this session; the next 401 persists it */
  }
}

/** Load the persisted flag at boot. */
export async function loadNeedsRepair(db: TillDb = tillDb()): Promise<boolean> {
  const row = await db.device.get('self');
  needs = row?.needsRepair === true;
  emit();
  return needs;
}

/** Clear the in-memory flag (the persisted one is dropped when the new identity row is written). */
export function clearNeedsRepair(): void {
  if (!needs) return;
  needs = false;
  emit();
}

/** Test hook. */
export const resetRepairForTests = (): void => {
  needs = false;
  emit();
};

/** Unsent sales (live `sale.completed` rows still in the outbox; training sales are not counted). */
export async function countUnsentSales(db: TillDb = tillDb()): Promise<number> {
  const seqs = (await db.outbox.toCollection().primaryKeys()) as number[];
  if (seqs.length === 0) return 0;
  const events = await db.journal.bulkGet(seqs);
  return events.filter((e) => e?.type === 'sale.completed' && !e.training).length;
}

/**
 * The till's (seq, hash) list for a re-pair request: from the last event the hub acknowledged (just below
 * the oldest unsent outbox row; none when that is 0) through the till's last seq. Outbox empty = only the
 * last event. Empty journal = [].
 */
export async function buildResumeChain(
  db: TillDb,
): Promise<Array<{ seq: number; hash: string }> | 'too_long'> {
  const last = await db.journal.orderBy('seq').last();
  if (last === undefined) return [];
  const oldest = await db.outbox.orderBy('seq').first();
  const from = oldest === undefined ? last.seq : Math.max(1, oldest.seq - 1);
  if (last.seq - from + 1 > MAX_RESUME_CHAIN) return 'too_long';
  const rows = await db.journal.where('seq').between(from, last.seq, true, true).toArray();
  return rows.map((e) => ({ seq: e.seq, hash: e.hash }));
}
