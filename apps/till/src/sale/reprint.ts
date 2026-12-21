import {
  printDocFor,
  type EventId,
  type Invoice,
  type JournalEvent,
  type MasterDataSnapshot,
  type PrintDoc,
  type UserId,
} from '../core';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import type { TillDb } from '../db/schema';
import {
  documentNoOf,
  printEvent as defaultPrintEvent,
  type PrintOptions,
  type PrintOutcome,
} from '../print/printer';
import { getMasterData } from '../sync/masterData';

export type ReprintRefusal = 'NOT_FOUND' | 'NOT_PRINTABLE' | 'NO_MASTER';

/** A reprint the till will not do; nothing was written. */
export class ReprintRefused extends Error {
  constructor(
    public readonly code: ReprintRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ReprintRefused';
  }
}

const MESSAGES: Record<ReprintRefusal, string> = {
  NOT_FOUND: "That document isn't on this till",
  NOT_PRINTABLE: "This kind of record can't be reprinted",
  NO_MASTER: 'Store data has not loaded yet',
};

const PRINTABLE: ReadonlySet<string> = new Set([
  'sale.completed',
  'invoice.voided',
  'refund.issued',
  'reading.x',
  'reading.z',
]);

export interface ReprintDeps {
  actorId: UserId;
  journal?: Journal;
  db?: TillDb;
  printEvent?: (e: JournalEvent, opts?: PrintOptions) => Promise<PrintOutcome>;
  master?: MasterDataSnapshot | null;
  /** Original invoice of a refund slip issued against another till's invoice (not in this journal). */
  originalInvoice?: Invoice;
}

/** The document a reprint of `source` shows (always carries "REPRINT"; never opens the drawer). */
export function reprintDoc(
  source: JournalEvent,
  events: readonly JournalEvent[],
  master: MasterDataSnapshot,
  originalInvoice?: Invoice,
): PrintDoc {
  const invoices = new Map<string, Invoice>();
  if (originalInvoice !== undefined) invoices.set(originalInvoice.id, originalInvoice);
  for (const e of events) {
    if (e.type === 'sale.completed') invoices.set(e.payload.invoice.id, e.payload.invoice);
  }
  return printDocFor(
    source,
    { master, invoiceById: (id) => invoices.get(id) },
    { reprint: true, kickDrawer: false },
  );
}

/**
 * Reprint a document (invoice, void/refund slip, X/Z reading) from this till's journal. Any
 * logged-in user may do it. Journals exactly one `document.reprinted { sourceEventId, documentNo }`
 * (the printer's own "didn't print -> No" path may already have written one during the call; then
 * none is added) and prints with `reprint: true`, never kicking the drawer. Consumes no serial.
 *
 * Returns the print outcome (the plan says `Promise<void>`). Limitation: a refund slip of ANOTHER
 * till's invoice can only be rendered if `originalInvoice` is supplied; otherwise the printer
 * reports its failure message.
 */
export async function reprint(sourceEventId: EventId, deps: ReprintDeps): Promise<PrintOutcome> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const print = deps.printEvent ?? defaultPrintEvent;
  const master = deps.master === undefined ? getMasterData() : deps.master;
  if (master === null) throw new ReprintRefused('NO_MASTER', MESSAGES.NO_MASTER);

  const source = await db.journal.where('eventId').equals(sourceEventId).first();
  if (source === undefined) throw new ReprintRefused('NOT_FOUND', MESSAGES.NOT_FOUND);
  if (!PRINTABLE.has(source.type)) {
    throw new ReprintRefused('NOT_PRINTABLE', MESSAGES.NOT_PRINTABLE);
  }

  const seqBefore = j.getState().lastSeq;
  const opts: PrintOptions = {
    reprint: true,
    kickDrawer: false,
    actorId: deps.actorId,
    ...(deps.originalInvoice === undefined ? {} : { originalInvoice: deps.originalInvoice }),
  };
  let outcome: PrintOutcome;
  try {
    outcome = await print(source, opts);
  } finally {
    const after = await db.journal.where('seq').above(seqBefore).toArray();
    const alreadyLogged = after.some(
      (e) => e.type === 'document.reprinted' && e.payload.sourceEventId === source.eventId,
    );
    if (!alreadyLogged) {
      await j.appendEvents([
        {
          type: 'document.reprinted',
          actorId: deps.actorId,
          payload: () => ({ sourceEventId: source.eventId, documentNo: documentNoOf(source) }),
        },
      ]);
    }
  }
  return outcome;
}
