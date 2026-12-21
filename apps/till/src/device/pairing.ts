/**
 * Device pairing with a back-office pairing code, plus journal restore/consistency check.
 *
 * Origin: the till is served by the hub, so requests go to `location.origin` (same-origin: no CORS).
 * The `hubOrigin` the hub reports is stored in the identity for display only.
 *
 * pair() = POST /v1/pair, then reconcile the local journal with the hub (using the new token, in memory),
 * and only then store the identity. A mismatch therefore leaves the device unpaired (reload -> pairing).
 *
 * Reconcile (GET /v1/tills/me/cursor):
 *  - local journal empty, hub holds events (hubContiguousSeq > 0): page them in, verifyChain, and write them
 *    to `journal` only (NOT the outbox: the hub already has them) in one transaction. Serials then continue
 *    because the journal refold (`load()`) reads them. Only the contiguous prefix (seq <= hubContiguousSeq).
 *  - local journal non-empty: local last seq < hubContiguousSeq -> mismatch. Otherwise compare the hub's event
 *    at seq = hubContiguousSeq with the local one (min(localLast, hubContiguousSeq) is always hubContiguousSeq
 *    here); different hash -> mismatch. Local ahead of the hub is normal (outbox not drained yet).
 *  - both empty: normal start (no till.initialized event in R1).
 */
import {
  HubError,
  HubUnreachable,
  classifyHubError,
  createHubClient,
  type HubClient,
} from '../sync/hubClient';
import { tillDb } from '../db/instance';
import type { DeviceIdentity, TillDb } from '../db/schema';
import { verifyChain, type JournalEvent } from '../core';
import { buildResumeChain } from './repair';

export type { DeviceIdentity } from '../db/schema';

const PAGE_LIMIT = 500;

export const journalMismatchMessage = (local: number, hub: number): string =>
  `This till's journal doesn't match the hub (local ${String(local)}, hub ${String(hub)}) — call support`;

export class JournalMismatchError extends Error {
  constructor(
    readonly local: number,
    readonly hub: number,
  ) {
    super(journalMismatchMessage(local, hub));
    this.name = 'JournalMismatchError';
  }
}

export async function getDevice(db: TillDb = tillDb()): Promise<DeviceIdentity | null> {
  const row = await db.device.get('self');
  return row?.identity ?? null;
}

export interface ReconcileResult {
  restored: number;
}

export async function reconcileJournal(db: TillDb, hub: HubClient): Promise<ReconcileResult> {
  const cursor = await hub.cursor();
  const hubSeq = cursor.hubContiguousSeq;
  const last = await db.journal.orderBy('seq').last();

  if (last === undefined) {
    if (hubSeq === 0) return { restored: 0 };
    const events: JournalEvent[] = [];
    let after = 0;
    for (;;) {
      const page = await hub.eventsPage(after, PAGE_LIMIT);
      events.push(...page.events.filter((e) => e.seq <= hubSeq));
      if (page.nextAfterSeq === null || page.events.length === 0) break;
      after = page.nextAfterSeq;
    }
    const check = verifyChain(events);
    if (!check.ok || events.length !== hubSeq) throw new JournalMismatchError(0, hubSeq);
    await db.transaction('rw', db.journal, async () => {
      await db.journal.bulkAdd(events);
    });
    return { restored: events.length };
  }

  if (last.seq < hubSeq) throw new JournalMismatchError(last.seq, hubSeq);
  if (hubSeq > 0) {
    const page = await hub.eventsPage(hubSeq - 1, 1);
    const theirs = page.events[0];
    const mine = await db.journal.get(hubSeq);
    if (
      theirs === undefined ||
      mine === undefined ||
      theirs.seq !== hubSeq ||
      theirs.hash !== mine.hash
    ) {
      throw new JournalMismatchError(last.seq, hubSeq);
    }
  }
  return { restored: 0 };
}

export interface PairDeps {
  db?: TillDb;
  /** Origin of the hub; default `location.origin`. */
  origin?: string;
  fetch?: typeof fetch;
}

export async function pair(
  code: string,
  deviceLabel: string,
  deps: PairDeps = {},
): Promise<DeviceIdentity> {
  const db = deps.db ?? tillDb();
  const origin = deps.origin ?? location.origin;
  const opts = deps.fetch === undefined ? { hooks: null } : { hooks: null, fetch: deps.fetch };
  const res = await createHubClient(origin, null, opts).pair({ pairingCode: code, deviceLabel });
  const identity: DeviceIdentity = { ...res.identity, tillToken: res.tillToken };
  await reconcileJournal(db, createHubClient(origin, res.tillToken, opts));
  await db.device.put({ id: 'self', identity });
  return identity;
}

export class RepairIdentityError extends Error {
  constructor() {
    super(
      'The hub paired a different till than this one — the code was for another till. Call support',
    );
    this.name = 'RepairIdentityError';
  }
}

export class ResumeTooLongError extends Error {
  constructor() {
    super('Too many unsent records to re-pair from this screen — call support');
    this.name = 'ResumeTooLongError';
  }
}

/**
 * Re-pair the SAME till after the hub stopped recognising it. Nothing in the journal or outbox is changed:
 *  1. build `resume` (this till's seq/hash from the last hub-acknowledged event to its last seq);
 *  2. POST /v1/pair with it — the hub checks it BEFORE consuming the code or revoking any token;
 *  3. assert the identity is unchanged (same tillId and MIN), reconcile (local ahead of the hub is fine);
 *  4. only then replace the stored token (this also drops the persisted needs-re-pair flag).
 * The caller points the app at the new token (`configureHub`) and clears the in-memory flag.
 */
export async function repair(
  code: string,
  deviceLabel: string,
  deps: PairDeps = {},
): Promise<DeviceIdentity> {
  const db = deps.db ?? tillDb();
  const origin = deps.origin ?? location.origin;
  const old = await getDevice(db);
  if (old === null) throw new Error('This till is not paired');
  const chain = await buildResumeChain(db);
  if (chain === 'too_long') throw new ResumeTooLongError();
  const opts = deps.fetch === undefined ? { hooks: null } : { hooks: null, fetch: deps.fetch };
  const res = await createHubClient(origin, null, opts).pair({
    pairingCode: code,
    deviceLabel,
    resume: { tillId: old.tillId, chain },
  });
  if (res.identity.tillId !== old.tillId || res.identity.min !== old.min) {
    throw new RepairIdentityError();
  }
  await reconcileJournal(db, createHubClient(origin, res.tillToken, opts));
  const identity: DeviceIdentity = { ...res.identity, tillToken: res.tillToken };
  await db.device.put({ id: 'self', identity });
  return identity;
}

/** User-facing text for a failed pair(). */
export function pairErrorMessage(err: unknown): string {
  if (err instanceof HubUnreachable) return "Can't reach the hub — check the network";
  if (err instanceof HubError) {
    if (err.status === 429) return 'Too many attempts — wait a minute and try again';
    const c = classifyHubError(err);
    if (c.kind === 'pair') {
      if (c.value.error === 'pairing_code_expired')
        return 'Code expired — ask for a new one in the back office';
      if (c.value.error === 'too_many_attempts')
        return 'Too many attempts — wait a minute and try again';
      if (c.value.error === 'pairing_code_wrong_till')
        return 'This code is for a different till — ask for a code for this till in the back office';
      if (c.value.error === 'till_in_use')
        return "This till is still in use on another device, and that device may have sales the hub hasn't received. Use that device, or if it is broken or lost, retire this till in the back office and set up a new till.";
      if (c.value.error === 'journal_mismatch')
        return "This till's records don't match the hub — call support";
    }
    if (err.status === 400)
      return "Couldn't pair this till — check the code and name and try again";
    return 'Code not recognised';
  }
  if (err instanceof JournalMismatchError) return err.message;
  if (err instanceof RepairIdentityError || err instanceof ResumeTooLongError) return err.message;
  return "Couldn't pair this till — try again";
}
