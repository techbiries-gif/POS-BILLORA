import { isDeepStrictEqual } from 'node:util';
import { CoreError, computeXReading, computeZReading } from '@pos-base/core';
import type { IsoTimestamp, JournalEvent, XReading, ZReading } from '@pos-base/core';

export class ReadingNotFoundError extends Error {}
export class ReadingConflictError extends Error {}

export type ReadingReport =
  | { kind: 'x'; reading: XReading }
  | { kind: 'z'; reading: ZReading; stored: ZReading | null; matches: boolean };

const storedZFor = (
  events: readonly JournalEvent[],
  businessDate: string,
): { index: number; reading: ZReading } | undefined => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.type === 'reading.z' && e.payload.reading.businessDate === businessDate) {
      return { index: i, reading: e.payload.reading };
    }
  }
  return undefined;
};

/**
 * Recomputes a reading from one till's journal (`events`: seq order) using core only.
 *
 * Windows are by journal position (core), never by time, so a till clock that stepped back cannot
 * drop events. Z with a stored `reading.z` for the date: recomputed over every journal event
 * before that Z (any business date tag) and compared to the stored payload (deep equal). Without a stored Z it is a preview over every
 * event up to the business date, stamped `now`.
 *
 * X is "since the last Z" (core windowing), over events up to and including the business date;
 * its `to` is the last of those events' time. If a Z has already closed that date the window is empty-after-Z.
 */
export const recomputeReading = (
  events: readonly JournalEvent[],
  args: { kind: 'x' | 'z'; businessDate: string; now: Date },
): ReadingReport => {
  const upTo = events.filter((e) => e.businessDate <= args.businessDate);
  const last = upTo[upTo.length - 1];
  if (last === undefined) throw new ReadingNotFoundError('no events for this till and date');
  try {
    if (args.kind === 'x') {
      return {
        kind: 'x',
        reading: computeXReading(upTo, { readingNo: 0, to: last.occurredAt }),
      };
    }
    // A stored Z covers every event before it in the journal (by position, like the till), so
    // slice the full journal, not the business-date filter.
    const found = storedZFor(events, args.businessDate);
    if (found !== undefined) {
      const reading = computeZReading(events.slice(0, found.index), {
        businessDate: args.businessDate as ZReading['businessDate'],
        to: found.reading.to,
      });
      return {
        kind: 'z',
        reading,
        stored: found.reading,
        matches: isDeepStrictEqual(reading, found.reading),
      };
    }
    const reading = computeZReading(upTo, {
      businessDate: args.businessDate as ZReading['businessDate'],
      to: args.now.toISOString() as IsoTimestamp,
    });
    return { kind: 'z', reading, stored: null, matches: false };
  } catch (e) {
    if (e instanceof CoreError && e.code === 'TRAINING_ONLY') {
      throw new ReadingConflictError('till is in training mode');
    }
    throw e;
  }
};

/** The stored reading event a print request refers to: the Z for the date, or the latest X of it. */
export const storedReadingEvent = (
  events: readonly JournalEvent[],
  kind: 'x' | 'z',
  businessDate: string,
): JournalEvent | undefined => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e === undefined) continue;
    if (kind === 'z' && e.type === 'reading.z' && e.payload.reading.businessDate === businessDate) {
      return e;
    }
    if (kind === 'x' && e.type === 'reading.x' && e.businessDate === businessDate) return e;
  }
  return undefined;
};
