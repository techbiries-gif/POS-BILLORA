import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { canonicalJson } from './canonical.js';
import { isTerminalEvent, type JournalEvent, type UnsealedEvent } from './events.js';

export const GENESIS_HASH: string = '0'.repeat(64);

/** SHA-256 hex over canonicalJson of every field except `hash`. */
export const hashEvent = (e: Omit<JournalEvent, 'hash'>): string => {
  const rest: Record<string, unknown> = { ...e };
  delete rest['hash'];
  return bytesToHex(sha256(utf8ToBytes(canonicalJson(rest))));
};

export const sealEvent = (
  prev: { seq: number; hash: string } | null,
  e: UnsealedEvent,
): JournalEvent => {
  const body = {
    ...e,
    seq: prev === null ? 1 : prev.seq + 1,
    prevHash: prev === null ? GENESIS_HASH : prev.hash,
  } as Omit<JournalEvent, 'hash'>;
  return { ...body, hash: hashEvent(body) } as JournalEvent;
};

export type ChainResult =
  | { ok: true }
  | { ok: false; index: number; reason: 'hash' | 'prevHash' | 'seq' | 'till' | 'retired' };

/**
 * Verifies events of ONE till, in order. A suffix may be verified: the first event's prevHash
 * is only checked against GENESIS_HASH when its seq is 1. Check order per event:
 * till, seq, prevHash, hash, then nothing may follow `till.retired` ('retired').
 */
export const verifyChain = (events: readonly JournalEvent[]): ChainResult => {
  const first = events[0];
  if (first === undefined) return { ok: true };
  for (let i = 0; i < events.length; i++) {
    const e = events[i] as JournalEvent;
    const prev = i === 0 ? undefined : (events[i - 1] as JournalEvent);
    if (e.tillId !== first.tillId) return { ok: false, index: i, reason: 'till' };
    if (prev === undefined ? e.seq < 1 : e.seq !== prev.seq + 1) {
      return { ok: false, index: i, reason: 'seq' };
    }
    if (
      prev === undefined ? e.seq === 1 && e.prevHash !== GENESIS_HASH : e.prevHash !== prev.hash
    ) {
      return { ok: false, index: i, reason: 'prevHash' };
    }
    if (hashEvent(e) !== e.hash) return { ok: false, index: i, reason: 'hash' };
    if (prev !== undefined && isTerminalEvent(prev)) {
      return { ok: false, index: i, reason: 'retired' };
    }
  }
  return { ok: true };
};
