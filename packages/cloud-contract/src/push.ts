import { z } from 'zod';
import { type StoreMasterData, validateStoreMasterData } from '@pos-base/core';

/** Largest batch `hub_push_events` accepts. */
export const MAX_PUSH_BATCH = 500;

export type MasterDataResponse = StoreMasterData | { unchanged: true; version: number };

const UnchangedSchema = z
  .object({ unchanged: z.literal(true), version: z.number().int() })
  .strict();

const StoreMasterDataSchema = z.custom<StoreMasterData>().superRefine((v, ctx) => {
  const r = validateStoreMasterData(v);
  if (!r.ok) {
    for (const message of r.errors) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  }
});

/** What `hub_masterdata(known_version)` returns; the full form is validated by core. */
export const MasterDataResponseSchema: z.ZodType<MasterDataResponse> = z.union([
  UnchangedSchema,
  StoreMasterDataSchema,
]);

export const PushResultSchema = z
  .object({
    eventId: z.string().min(1),
    status: z.enum(['accepted', 'duplicate', 'conflict', 'rejected']),
    reason: z
      .enum([
        'chain_break',
        'hash_mismatch',
        'wrong_store',
        'unknown_till',
        'invalid',
        'till_retired',
      ])
      .optional(),
  })
  .strict();

export interface PushResult {
  eventId: string;
  status: 'accepted' | 'duplicate' | 'conflict' | 'rejected';
  reason?:
    'chain_break' | 'hash_mismatch' | 'wrong_store' | 'unknown_till' | 'invalid' | 'till_retired';
}
