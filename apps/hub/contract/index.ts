/**
 * Hub HTTP contract (`@pos-base/hub/contract`): zod schemas and inferred types for every
 * request/response in plan §1. Domain types come from `@pos-base/core` and are never redefined;
 * core types are validated by wrapping core's own validators so there is one definition.
 */
import { z } from 'zod';
import { validateEvent, validateMasterData } from '@pos-base/core';
import type {
  JournalEvent,
  MasterDataSnapshot,
  PrintDoc,
  IsoTimestamp,
  EventId,
  TillId,
  StoreId,
  BusinessId,
  UserId,
} from '@pos-base/core';
import type { PrinterFault } from '@pos-base/escpos-transport';

export type {
  JournalEvent,
  MasterDataSnapshot,
  PrintDoc,
  IsoTimestamp,
  EventId,
  TillId,
  StoreId,
  BusinessId,
  UserId,
  PrinterFault,
};

export const HUB_API_VERSION = 1 as const;
export const MAX_EVENTS_PER_BATCH = 500;
export const MAX_EVENTS_PAGE = 1000;
export const MAX_PRINT_BLOCKS = 2000;
const MAX_TEXT = 1000;

// ---- Wrappers over core validators ---------------------------------------------------------

/** A JournalEvent, accepted only if core's `validateEvent` (shape + recomputed hash) accepts it. */
export const JournalEventSchema = z.unknown().transform((x, ctx): JournalEvent => {
  const r = validateEvent(x);
  if (!r.ok) {
    for (const issue of r.issues) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
    return z.NEVER;
  }
  return r.event;
});

/** A till's MasterDataSnapshot, accepted only if core's `validateMasterData` accepts it. */
export const MasterDataSnapshotSchema = z.unknown().transform((x, ctx): MasterDataSnapshot => {
  const r = validateMasterData(x);
  if (!r.ok) {
    for (const e of r.errors) ctx.addIssue({ code: z.ZodIssueCode.custom, message: e });
    return z.NEVER;
  }
  return r.value;
});

// ---- Print doc (core has no validator; schema checked against core's PrintDoc type) --------

const text = z.string().max(MAX_TEXT);
const PrintBlockSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('text'),
      text,
      align: z.enum(['left', 'center', 'right']).optional(),
      bold: z.boolean().optional(),
      size: z.enum(['normal', 'double-height', 'double']).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal('row'), left: text, right: text, bold: z.boolean().optional() })
    .strict(),
  z.object({ kind: z.literal('rule'), char: z.enum(['-', '=']).optional() }).strict(),
  z.object({ kind: z.literal('feed'), lines: z.number().int().min(0).max(255) }).strict(),
  z.object({ kind: z.literal('cut') }).strict(),
  z.object({ kind: z.literal('drawer') }).strict(),
]);

// Cast through ZodType<PrintDoc>: with exactOptionalPropertyTypes, zod's optional output includes
// `undefined`; the assignment below still fails to compile if the block shapes drift from core.
export const PrintDocSchema = z
  .array(PrintBlockSchema)
  .max(MAX_PRINT_BLOCKS) as unknown as z.ZodType<PrintDoc, z.ZodTypeDef, unknown>;
type _BlocksMatchCore =
  z.input<typeof PrintBlockSchema> extends infer B
    ? PrintDoc[number] extends B
      ? true
      : never
    : never;
const _blocksMatchCore: _BlocksMatchCore = true;
void _blocksMatchCore;

// ---- Primitives -----------------------------------------------------------------------------

const id = z.string().min(1).max(200);
const isoTimestamp = z.string().min(1).max(40);
const nonNegInt = z.number().int().min(0);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PrinterFaultSchema = z.enum(['offline', 'paper_out', 'cover_open', 'timeout', 'unknown']);

// ---- Time -----------------------------------------------------------------------------------

export const TimeResponseSchema = z.object({
  now: isoTimestamp,
  clockSynced: z.boolean(),
  hubId: id,
  apiVersion: z.literal(HUB_API_VERSION),
  minHelperVersion: z.string().min(1),
});
export type TimeResponse = z.infer<typeof TimeResponseSchema>;

// ---- Pairing --------------------------------------------------------------------------------

/** Longest `resume.chain` the hub accepts (about 450 KB of JSON, under Fastify's 1 MB body limit). */
export const MAX_RESUME_CHAIN = 5000;

/**
 * Re-pairing a till the hub stopped recognising. `chain` is the till's own (seq, hash) list from the last
 * event the hub acknowledged (the seq just below the oldest unsent outbox row; omitted when that is 0)
 * through the till's last seq; `[]` for an empty journal. The hub checks it BEFORE it consumes the code or
 * revokes any token.
 */
export const PairResumeSchema = z.object({
  tillId: id,
  chain: z
    .array(z.object({ seq: z.number().int().positive(), hash: z.string().min(1).max(128) }))
    .max(MAX_RESUME_CHAIN),
});
export type PairResume = z.infer<typeof PairResumeSchema>;

export const PairRequestSchema = z.object({
  pairingCode: z.string().min(1).max(64),
  deviceLabel: z.string().min(1).max(100),
  resume: PairResumeSchema.optional(),
});
export type PairRequest = z.infer<typeof PairRequestSchema>;

export const TillIdentitySchema = z.object({
  tillId: id,
  storeId: id,
  businessId: id,
  min: z.string(),
  hubId: id,
  hubOrigin: z.string().min(1),
});
export type TillIdentity = z.infer<typeof TillIdentitySchema>;

export const PairResponseSchema = z.object({
  tillToken: z.string().min(1),
  identity: TillIdentitySchema,
});
export type PairResponse = z.infer<typeof PairResponseSchema>;

export const PairErrorSchema = z.object({
  error: z.enum([
    'pairing_code_invalid',
    'pairing_code_expired',
    'too_many_attempts',
    /** Re-pair only: the code is for a different till than the one that is re-pairing (403). */
    'pairing_code_wrong_till',
    /** Re-pair only: the till's records are not a continuation of the hub's (409). */
    'journal_mismatch',
    /**
     * Fresh pair (no resume) of a till whose current device may hold records the hub does not have (409).
     * Nothing is used up: the code stays valid, the old token stays live, no failed attempt is counted.
     */
    'till_in_use',
  ]),
});
export type PairError = z.infer<typeof PairErrorSchema>;

// ---- Events ---------------------------------------------------------------------------------

/**
 * The till's journal head when it sent this batch: `seq` = its last journal seq; `unsentSales` = its
 * non-training `sale.completed` events after the last event of this batch (round 8, retiring a till).
 */
export const TillHeadSchema = z.object({ seq: nonNegInt, unsentSales: nonNegInt });
export type TillHead = z.infer<typeof TillHeadSchema>;

export const EventsRequestSchema = z.object({
  events: z.array(JournalEventSchema).max(MAX_EVENTS_PER_BATCH),
  head: TillHeadSchema.optional(),
});
export type EventsRequest = z.infer<typeof EventsRequestSchema>;

export const TillCursorSchema = z.object({
  hubContiguousSeq: nonNegInt,
  cloudAckedSeq: nonNegInt,
  missing: z.array(z.number().int()).max(100),
});
export type TillCursor = z.infer<typeof TillCursorSchema>;

export const EventsResponseSchema = z.object({
  results: z.array(z.object({ eventId: id, status: z.enum(['stored', 'duplicate']) })),
  cursor: TillCursorSchema,
});
export type EventsResponse = z.infer<typeof EventsResponseSchema>;

export const EventsErrorSchema = z.union([
  z.object({ error: z.enum(['event_conflict', 'seq_conflict']), eventId: id }),
  z.object({
    error: z.literal('till_retired'),
    eventId: id,
    /**
     * The hub's stored `till.retired` event for this till (seq and hash). A till whose reply was lost can
     * compare it with its own final event and treat a match as delivered. Absent if the hub cannot name it.
     */
    head: z.object({ seq: nonNegInt, hash: z.string().min(1) }).optional(),
  }),
  z.object({ error: z.literal('invalid_event'), eventId: id, issues: z.array(z.string()) }),
  z.object({ error: z.literal('wrong_till') }),
  z.object({ error: z.literal('till_revoked') }),
]);
export type EventsError = z.infer<typeof EventsErrorSchema>;

export const TillEventsPageSchema = z.object({
  events: z.array(JournalEventSchema).max(MAX_EVENTS_PAGE),
  nextAfterSeq: nonNegInt.nullable(),
});
export type TillEventsPage = z.infer<typeof TillEventsPageSchema>;

// ---- Master data, invoice lookup ------------------------------------------------------------

export const MasterResponseSchema = z.object({
  version: nonNegInt,
  snapshot: MasterDataSnapshotSchema,
});
export type MasterResponse = z.infer<typeof MasterResponseSchema>;

export const InvoiceLookupResponseSchema = z.object({
  sale: JournalEventSchema,
  adjustments: z.array(JournalEventSchema),
});
export type InvoiceLookupResponse = z.infer<typeof InvoiceLookupResponseSchema>;

// ---- Printing -------------------------------------------------------------------------------

export const PrintJobStateSchema = z.enum([
  'queued',
  'sending',
  'printed',
  'needs_attention',
  'uncertain',
  'failed',
]);
export type PrintJobState = z.infer<typeof PrintJobStateSchema>;

/**
 * How long the till waits for a print job (from enqueue) before it gives up and journals no
 * `drawer.opened`. The hub retries a job far longer (minutes), so it must DROP the drawer kick on
 * any attempt that starts after this deadline: otherwise the drawer could open with nothing recorded.
 */
export const PRINT_KICK_DEADLINE_MS = 30_000;

export const PrintRequestSchema = z.object({
  jobId: z.string().regex(UUID_RE, 'jobId must be a UUID'),
  sourceEventId: id.nullable(),
  doc: PrintDocSchema,
  kickDrawer: z.boolean(),
});
export type PrintRequest = z.infer<typeof PrintRequestSchema>;

export const PrintJobStatusSchema = z.object({
  jobId: z.string().regex(UUID_RE),
  state: PrintJobStateSchema,
  fault: PrinterFaultSchema.optional(),
  /**
   * True only when the attempt whose bytes reached the printer (the one that ended `printed`, or
   * `uncertain` with bytes written) carried the drawer kick. The till journals `drawer.opened` for a
   * hub print only when this is true; a late attempt (kick dropped) and a supervisor reprint are false.
   */
  kicked: z.boolean(),
});
// Written out (not z.infer) so `fault` is optional-not-undefined under exactOptionalPropertyTypes.
export type PrintJobStatus = {
  jobId: string;
  state: PrintJobState;
  fault?: PrinterFault;
  kicked: boolean;
};

/**
 * `reprint` queues a rebuilt copy; `mark_done` settles the job as printed; `not_printed` settles an
 * `uncertain` job as `failed` (a supervisor confirms nothing came out): no reprint, no drawer kick.
 */
export const PrintResolveRequestSchema = z.object({
  action: z.enum(['reprint', 'mark_done', 'not_printed']),
  supervisorId: id,
  supervisorPin: z.string().regex(/^\d{4,8}$/, 'PIN must be 4-8 digits'),
});
export type PrintResolveRequest = z.infer<typeof PrintResolveRequestSchema>;

// ---- Helper distribution --------------------------------------------------------------------

export const HelperInfoSchema = z.object({
  minVersion: z.string().min(1),
  downloads: z.array(
    z.object({
      platform: z.enum(['windows', 'linux', 'android']),
      version: z.string().min(1),
      url: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    }),
  ),
});
export type HelperInfo = z.infer<typeof HelperInfoSchema>;

// ---- Status ---------------------------------------------------------------------------------

export const StatusResponseSchema = z.object({
  hubId: id,
  version: z.string(),
  hostname: z.string(),
  certNotAfter: isoTimestamp.nullable(),
  clockSynced: z.boolean(),
  cloud: z.object({
    lastOkAt: isoTimestamp.nullable(),
    pendingEvents: nonNegInt,
    lastError: z.string().nullable(),
  }),
  printers: z.array(
    z.object({
      id,
      state: z.enum(['ok', 'needs_attention', 'offline', 'unknown']),
      fault: PrinterFaultSchema.optional(),
    }),
  ),
  tills: z.array(
    z.object({
      id,
      lastSeenAt: isoTimestamp.nullable(),
      cursor: TillCursorSchema,
      openGaps: nonNegInt,
      skewSeconds: z.number().nullable(),
      skewWarning: z.boolean(),
      /** Present (as 'retiring') only while the back office is retiring the till. */
      status: z.enum(['active', 'retiring']).optional(),
    }),
  ),
  alerts: z.array(z.object({ kind: z.string(), detail: z.string(), createdAt: isoTimestamp })),
});
export type StatusResponse = z.infer<typeof StatusResponseSchema>;

// ---- Generic error --------------------------------------------------------------------------

export const ApiErrorSchema = z.object({ error: z.string(), message: z.string().optional() });
export type ApiError = z.infer<typeof ApiErrorSchema>;
