import {
  CoreError,
  formatDocumentNo,
  voidInvoice,
  type Invoice,
  type InvoiceId,
  type JournalEvent,
  type MasterDataSnapshot,
  type UserId,
} from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import type { TillDb } from '../db/schema';
import { printEvent as defaultPrintEvent, type PrintOptions } from '../print/printer';
import { getMasterData } from '../sync/masterData';

export type VoidRefusal =
  | 'NOT_FOUND'
  | 'REASON_REQUIRED'
  | 'NO_MASTER'
  | 'ALREADY_VOIDED'
  | 'VOID_AFTER_Z'
  | 'TRAINING_ONLY'
  | 'NOT_IN_TRAINING';

/** A void the till will not record; the message is safe to show the cashier. Nothing was written. */
export class VoidRefused extends Error {
  constructor(
    public readonly code: VoidRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'VoidRefused';
  }
}

const MESSAGES: Record<VoidRefusal, string> = {
  NOT_FOUND: "That invoice isn't on this till",
  REASON_REQUIRED: 'Choose a reason',
  NO_MASTER: 'Store data has not loaded yet',
  ALREADY_VOIDED: 'This invoice is already voided',
  VOID_AFTER_Z: "The day's Z reading is done — use refund instead",
  TRAINING_ONLY: 'Training invoices can only be voided in training mode',
  NOT_IN_TRAINING: "Live invoices can't be voided in training mode",
};

const refusal = (code: VoidRefusal): VoidRefused => new VoidRefused(code, MESSAGES[code]);

const fromCore = (err: unknown): unknown => {
  if (err instanceof CoreError) {
    switch (err.code) {
      case 'ALREADY_VOIDED':
      case 'VOID_AFTER_Z':
      case 'TRAINING_ONLY':
      case 'NOT_IN_TRAINING':
        return refusal(err.code);
    }
  }
  return err;
};

export interface VoidSaleDeps {
  actorId: UserId;
  journal?: Journal;
  db?: TillDb;
  master?: MasterDataSnapshot;
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
  printEvent?: (e: JournalEvent, opts?: PrintOptions) => Promise<unknown>;
}

/** The original invoice, from this till's journal (`sale.completed`). */
export async function findInvoice(db: TillDb, invoiceId: InvoiceId): Promise<Invoice | null> {
  const sales = await db.journal.filter((e) => e.type === 'sale.completed').toArray();
  for (const e of sales) {
    if (e.type === 'sale.completed' && e.payload.invoice.id === invoiceId) return e.payload.invoice;
  }
  return null;
}

/**
 * Void a completed sale (after payment). Checks core first (so a doomed void never asks for a
 * supervisor), then supervisor PIN, then journals `invoice.voided` — the slip number comes from the
 * till's own void series (or training), never the invoice series — and prints the slip. A cash sale
 * hands cash back, so the drawer opens (not in training).
 * Returns the event, or null if the supervisor prompt was cancelled.
 */
export async function voidSale(
  invoiceId: InvoiceId,
  reasonId: string,
  deps: VoidSaleDeps,
): Promise<JournalEvent | null> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const master = deps.master ?? getMasterData();
  if (master === null) throw refusal('NO_MASTER');
  const ask = deps.requireSupervisor ?? defaultRequireSupervisor;
  const print = deps.printEvent ?? defaultPrintEvent;

  const invoice = await findInvoice(db, invoiceId);
  if (invoice === null) throw refusal('NOT_FOUND');
  const reason = master.voidReasons.find((r) => r.id === reasonId);
  if (reason === undefined || reason.kind !== 'invoice-void' || !reason.active) {
    throw refusal('REASON_REQUIRED');
  }

  // Pre-check with a placeholder approver: only the supervisor id is unknown yet.
  try {
    voidInvoice(j.getState(), invoice, reasonId, 'pending-approval' as UserId);
  } catch (err) {
    throw fromCore(err);
  }

  const sup = await ask(`Void invoice ${invoice.documentNo}`);
  if (sup === null) return null;

  let written: JournalEvent[];
  try {
    written = await j.appendEvents([
      {
        type: 'invoice.voided',
        actorId: deps.actorId,
        payload: (s) => {
          // Re-checked against the state the append actually sees.
          const { reversed } = voidInvoice(j.getState(), invoice, reasonId, sup.supervisorId);
          const slipNo = s.next(s.inTraining ? 'training' : 'void');
          return {
            invoiceId: invoice.id,
            invoiceDocumentNo: invoice.documentNo,
            slipNo,
            slipDocumentNo: formatDocumentNo(
              s.inTraining ? 'training' : 'void',
              slipNo,
              master.till.invoiceSerialWidth,
            ),
            reasonId,
            supervisorId: sup.supervisorId,
            reversed,
            payments: invoice.payments,
          };
        },
      },
    ]);
  } catch (err) {
    throw fromCore(err);
  }
  const event = written[0];
  if (event === undefined) throw new Error('invoice.voided was not written');

  const opensDrawer = invoice.payments.some(
    (p) => master.tenderTypes.find((t) => t.id === p.tenderTypeId)?.opensDrawer === true,
  );
  // Surfaced by the print queue / prompts, never by undoing the void.
  void Promise.resolve(
    print(event, { kickDrawer: opensDrawer && !invoice.training, actorId: deps.actorId }),
  ).catch(() => undefined);
  return event;
}
