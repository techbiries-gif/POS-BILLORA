import Dexie, { type Table } from 'dexie';
import type { JournalEvent } from '../core';
import type { TillIdentity } from '../contracts';

/** Outbox row: the event body lives only in `journal` (looked up by seq). */
export interface OutboxRow {
  seq: number;
  eventId: string;
  attempts: number;
  lastError: string | null;
}

export interface MasterRow {
  key: string;
  value: unknown;
}

export type DeviceIdentity = TillIdentity & { tillToken: string };

export interface DeviceRow {
  id: 'self';
  identity?: DeviceIdentity;
  [k: string]: unknown;
}

export interface DraftRow {
  cartId: string;
  [k: string]: unknown;
}

export interface PrintQueueRow {
  jobId: string;
  [k: string]: unknown;
}

/** There is deliberately no counters table: serials come from folding the journal. */
export class TillDb extends Dexie {
  journal!: Table<JournalEvent, number>;
  outbox!: Table<OutboxRow, number>;
  master!: Table<MasterRow, string>;
  device!: Table<DeviceRow, string>;
  drafts!: Table<DraftRow, string>;
  printQueue!: Table<PrintQueueRow, string>;

  constructor(name = 'till') {
    super(name);
    this.version(1).stores({
      journal: 'seq, eventId, type, businessDate',
      outbox: 'seq, eventId, attempts, lastError',
      master: 'key',
      device: 'id',
      drafts: 'cartId',
      printQueue: 'jobId',
    });
  }
}

export const createTillDb = (name = 'till'): TillDb => new TillDb(name);
