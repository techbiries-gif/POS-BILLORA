import { EVENT_TYPES, type JournalEvent } from './events.js';
import { GENESIS_HASH, hashEvent } from './chain.js';

const HEX64 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Shape + hash recomputation. Payload internals are only checked to be an object in R1
 * (no per-type deep validation); the hash still covers every payload byte.
 */
export const validateEvent = (
  x: unknown,
): { ok: true; event: JournalEvent } | { ok: false; issues: string[] } => {
  if (!isObject(x)) return { ok: false, issues: ['event: must be an object'] };
  const issues: string[] = [];
  for (const k of ['eventId', 'businessId', 'storeId', 'tillId', 'actorId'] as const) {
    const v = x[k];
    if (typeof v !== 'string' || v === '') issues.push(`${k}: must be a non-empty string`);
  }
  if (typeof x['type'] !== 'string' || !(EVENT_TYPES as readonly string[]).includes(x['type'])) {
    issues.push(`type: unknown event type ${JSON.stringify(x['type'])}`);
  }
  if (x['schemaVersion'] !== 1) issues.push('schemaVersion: must be 1');
  const seq = x['seq'];
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
    issues.push('seq: must be an integer >= 1');
  }
  const occurredAt = x['occurredAt'];
  if (typeof occurredAt !== 'string' || !ISO.test(occurredAt)) {
    issues.push('occurredAt: must be an ISO timestamp with offset');
  }
  const businessDate = x['businessDate'];
  if (typeof businessDate !== 'string' || !DATE.test(businessDate)) {
    issues.push('businessDate: must be YYYY-MM-DD');
  }
  if (typeof x['training'] !== 'boolean') issues.push('training: must be a boolean');
  if (!isObject(x['payload'])) issues.push('payload: must be an object');
  const prevHash = x['prevHash'];
  const hash = x['hash'];
  if (typeof prevHash !== 'string' || !HEX64.test(prevHash)) {
    issues.push('prevHash: must be 64 lowercase hex chars');
  }
  if (typeof hash !== 'string' || !HEX64.test(hash)) {
    issues.push('hash: must be 64 lowercase hex chars');
  }
  if (typeof seq === 'number' && typeof prevHash === 'string') {
    if ((seq === 1) !== (prevHash === GENESIS_HASH)) {
      issues.push('prevHash: must be GENESIS_HASH exactly when seq is 1');
    }
  }
  if (issues.length === 0) {
    try {
      if (hashEvent(x as unknown as JournalEvent) !== hash) {
        issues.push('hash: does not match the event contents');
      }
    } catch (e) {
      issues.push(
        `hash: event is not canonicalisable (${e instanceof Error ? e.message : 'error'})`,
      );
    }
  }
  return issues.length === 0
    ? { ok: true, event: x as unknown as JournalEvent }
    : { ok: false, issues };
};
