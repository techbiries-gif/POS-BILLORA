import { z } from 'zod';

/** Most reports `hub_report_tills` accepts in one call. */
export const MAX_TILL_REPORTS = 200;

/**
 * One till's sync state as the hub sees it, sent to `hub_report_tills`.
 * `headSeq`, `unsentSales` and `lastSeenAt` are null until the till has reported to the hub.
 */
export const TillReportSchema = z
  .object({
    tillId: z.string().uuid(),
    /** Highest seq such that the hub holds every record 1..seq for the till (0 when none). */
    hubContiguousSeq: z.number().int().min(0),
    /** The till's last journal seq, as it last told the hub. */
    headSeq: z.number().int().min(0).nullable(),
    /** Non-training sales at the till that had not reached the hub when it last reported. */
    unsentSales: z.number().int().min(0).nullable(),
    /** ISO timestamp with offset of the till's last contact with the hub. */
    lastSeenAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type TillReport = z.infer<typeof TillReportSchema>;

/** What `hub_report_tills` returns. */
export const TillReportResultSchema = z
  .object({ saved: z.number().int().min(0), ignored: z.number().int().min(0) })
  .strict();

export type TillReportResult = z.infer<typeof TillReportResultSchema>;
