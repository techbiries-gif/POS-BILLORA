import { createHash, randomBytes } from 'node:crypto';
import { CoreError, normalizePairingCode, pairingCodeHash, verifyPin } from '@pos-base/core';
import type { Db } from '../db/open.js';
import {
  getTill,
  getUser,
  isTillRetired,
  latestStoreMaster,
  pairingEntries,
} from '../master/store.js';
import { hubContiguous } from '../journal/cursor.js';
import type { PairError, PairRequest, PairResponse } from '../../contract/index.js';

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

export const MAX_FAILED_ATTEMPTS = 10;
const ATTEMPT_WINDOW_MS = 10 * 60_000;
const ATTEMPT_PRUNE_MS = 60 * 60_000;

export interface HubIdentity {
  hubId: string;
  hostname: string;
}

/**
 * Is the hub's journal for this till a prefix of the till's? `chain` = the till's (seq, hash) from its
 * acknowledged anchor to its last seq. Empty chain = empty local journal (restores from the hub).
 */
const resumeMatches = (
  db: Db,
  tillId: string,
  chain: ReadonlyArray<{ seq: number; hash: string }>,
): boolean => {
  const first = chain[0];
  const last = chain[chain.length - 1];
  if (first === undefined || last === undefined) return true;
  for (let i = 1; i < chain.length; i++) {
    if (chain[i]?.seq !== (chain[i - 1]?.seq ?? 0) + 1) return false;
  }
  const h = hubContiguous(db, tillId);
  if (h > last.seq) return false; // the hub is ahead of the till
  if (h === 0) return first.seq === 1; // nothing acknowledged yet: the chain must start at the beginning
  if (h < first.seq) return false; // the hub lacks records the till believes it sent
  const mine = chain.find((c) => c.seq === h);
  const theirs = db
    .prepare('SELECT hash FROM events WHERE till_id = ? AND seq = ?')
    .get(tillId, h) as { hash: string } | undefined;
  return mine !== undefined && theirs !== undefined && mine.hash === theirs.hash;
};

/**
 * A fresh pair (no resume) hands the till's seq numbers and invoice serials to a new device, so it is only
 * safe when the hub provably holds everything the till's current device has: no live token at all, or a head
 * report (sent with the last ingest) that equals the hub's contiguous seq and is not older than the last
 * event the hub stored. Anything else (never reported a head, head ahead, head stale) may hide offline sales.
 */
const tillMayHoldUnsentRecords = (db: Db, tillId: string): boolean => {
  const live = db
    .prepare('SELECT 1 FROM till_tokens WHERE till_id = ? AND revoked_at IS NULL LIMIT 1')
    .get(tillId);
  if (live === undefined) return false;
  const seen = db
    .prepare('SELECT head_seq, head_reported_at FROM till_seen WHERE till_id = ?')
    .get(tillId) as { head_seq: number | null; head_reported_at: string | null } | undefined;
  if (seen === undefined || seen.head_seq === null || seen.head_reported_at === null) return true;
  if (seen.head_seq > hubContiguous(db, tillId)) return true;
  const last = db
    .prepare('SELECT MAX(received_at) AS at FROM events WHERE till_id = ?')
    .get(tillId) as {
    at: string | null;
  };
  return last.at !== null && Date.parse(seen.head_reported_at) < Date.parse(last.at);
};

/**
 * Pairs a till using a backoffice-issued code. Only SHA-256 hashes of the token and the code are
 * stored. `ip` keys the failed-attempt rate limit (more than 10 failures in 10 minutes -> 429).
 */
export const pairTill = (
  db: Db,
  req: PairRequest,
  now: () => Date,
  hub: HubIdentity,
  ip = 'unknown',
): PairResponse | PairError => {
  const at = now();
  const atIso = at.toISOString();
  db.prepare('DELETE FROM pair_attempts WHERE at < ?').run(
    new Date(at.getTime() - ATTEMPT_PRUNE_MS).toISOString(),
  );
  const recent = db
    .prepare('SELECT COUNT(*) AS n FROM pair_attempts WHERE ip = ? AND at >= ?')
    .get(ip, new Date(at.getTime() - ATTEMPT_WINDOW_MS).toISOString()) as { n: number };
  if (recent.n >= MAX_FAILED_ATTEMPTS) return { error: 'too_many_attempts' };

  const fail = (error: 'pairing_code_invalid' | 'pairing_code_expired'): PairError => {
    db.prepare('INSERT INTO pair_attempts (ip, at) VALUES (?, ?)').run(ip, atIso);
    return { error };
  };

  let codeHash: string;
  try {
    normalizePairingCode(req.pairingCode);
    codeHash = pairingCodeHash(req.pairingCode);
  } catch (e) {
    if (e instanceof CoreError) return fail('pairing_code_invalid');
    throw e;
  }

  const entry = pairingEntries(db).find((p) => p.codeHash === codeHash);
  if (!entry) return fail('pairing_code_invalid');
  if (db.prepare('SELECT 1 FROM used_pairing_codes WHERE code_hash = ?').get(codeHash)) {
    return fail('pairing_code_invalid');
  }
  if (Date.parse(entry.expiresAt) < at.getTime()) return fail('pairing_code_expired');

  const master = latestStoreMaster(db);
  const till = getTill(db, entry.tillId);
  if (!master || !till || isTillRetired(till)) return fail('pairing_code_invalid');

  // Re-pair (the till already has records): prove it is the SAME till and that the hub's chain is a prefix of
  // the till's BEFORE the code is consumed or any token revoked. Neither refusal counts as a failed attempt.
  if (req.resume !== undefined) {
    if (entry.tillId !== req.resume.tillId) return { error: 'pairing_code_wrong_till' };
    if (!resumeMatches(db, till.id, req.resume.chain)) return { error: 'journal_mismatch' };
  }

  // Fresh pair of a till still in use elsewhere: refuse before anything is consumed, revoked or counted.
  if (req.resume === undefined && tillMayHoldUnsentRecords(db, till.id)) {
    return { error: 'till_in_use' };
  }

  const token = randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('INSERT INTO used_pairing_codes (code_hash, till_id, used_at) VALUES (?, ?, ?)').run(
      codeHash,
      till.id,
      atIso,
    );
    db.prepare(
      'UPDATE till_tokens SET revoked_at = ? WHERE till_id = ? AND revoked_at IS NULL',
    ).run(atIso, till.id);
    db.prepare(
      'INSERT INTO till_tokens (token_hash, till_id, device_label, created_at) VALUES (?, ?, ?, ?)',
    ).run(sha256Hex(token), till.id, req.deviceLabel, atIso);
  })();

  return {
    tillToken: token,
    identity: {
      tillId: till.id,
      storeId: master.store.id,
      businessId: master.business.id,
      min: till.min,
      hubId: hub.hubId,
      hubOrigin: `https://${hub.hostname}`,
    },
  };
};

// ---- Supervisor PIN with lockout -------------------------------------------------------------

export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MS = 5 * 60_000;

interface PinState {
  fails: number;
  lockedUntil: number;
}
const pinStates = new WeakMap<Db, Map<string, PinState>>();

const stateFor = (db: Db, userId: string): PinState => {
  let m = pinStates.get(db);
  if (!m) {
    m = new Map();
    pinStates.set(db, m);
  }
  let s = m.get(userId);
  if (!s) {
    s = { fails: 0, lockedUntil: 0 };
    m.set(userId, s);
  }
  return s;
};

/** True only for an active supervisor/manager whose PIN matches; 5 wrong PINs lock the user 5 minutes. */
export const verifySupervisorPin = async (
  db: Db,
  userId: string,
  pin: string,
  now: () => Date = () => new Date(),
): Promise<boolean> => {
  const user = getUser(db, userId);
  if (!user || !user.active || user.pinHash === null) return false;
  if (user.role !== 'supervisor' && user.role !== 'manager') return false;
  const state = stateFor(db, userId);
  const t = now().getTime();
  if (state.lockedUntil > t) return false;
  if (await verifyPin(pin, user.pinHash)) {
    state.fails = 0;
    state.lockedUntil = 0;
    return true;
  }
  state.fails += 1;
  if (state.fails >= PIN_MAX_FAILS) {
    state.lockedUntil = t + PIN_LOCK_MS;
    state.fails = 0;
  }
  return false;
};
