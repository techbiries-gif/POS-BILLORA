import {
  CoreError,
  computeRefund,
  formatDocumentNo,
  sum,
  type Invoice,
  type InvoiceId,
  type InvoiceTotals,
  type JournalEvent,
  type MasterDataSnapshot,
  type Payment,
  type UserId,
} from '../core';
import { requireSupervisor as defaultRequireSupervisor } from '../auth/supervisor';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import type { TillDb } from '../db/schema';
import { printEvent as defaultPrintEvent, type PrintOptions } from '../print/printer';
import { getMasterData } from '../sync/masterData';
import { findInvoice } from './voidSale';

export type RefundRefusal =
  | 'NOT_FOUND'
  | 'REASON_REQUIRED'
  | 'NO_MASTER'
  | 'NOTHING_SELECTED'
  | 'REFUND_EXCEEDS_SOLD'
  | 'ALREADY_VOIDED'
  | 'OFFLINE_OTHER_TILL'
  | 'PAYMENT_MISMATCH'
  | 'REFERENCE_REQUIRED'
  | 'TRAINING_ONLY'
  | 'NOT_IN_TRAINING';

/** A refund the till will not record; the message is safe to show the cashier. Nothing was written. */
export class RefundRefused extends Error {
  constructor(
    public readonly code: RefundRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'RefundRefused';
  }
}

type FixedRefusal = Exclude<RefundRefusal, 'REFUND_EXCEEDS_SOLD'>;

const MESSAGES: Record<FixedRefusal, string> = {
  NOT_FOUND: "That invoice isn't on this till",
  REASON_REQUIRED: 'Choose a reason',
  NO_MASTER: 'Store data has not loaded yet',
  NOTHING_SELECTED: 'Choose at least one item to refund',
  ALREADY_VOIDED: 'This invoice was voided — there is nothing to refund',
  OFFLINE_OTHER_TILL: "Only this till's invoices are available offline",
  PAYMENT_MISMATCH: 'The refund payment must equal the refund amount',
  REFERENCE_REQUIRED: 'This tender needs a reference',
  TRAINING_ONLY: 'Training invoices can only be refunded in training mode',
  NOT_IN_TRAINING: "Live invoices can't be refunded in training mode",
};

const refusal = (code: FixedRefusal): RefundRefused => new RefundRefused(code, MESSAGES[code]);

/** An invoice from another till, as the hub returned it. */
export interface LookedUpInvoice {
  invoice: Invoice;
  /** The hub's adjustments for it (`refund.issued` / `invoice.voided`). */
  adjustments: JournalEvent[];
}

export interface RefundDeps {
  actorId: UserId;
  journal?: Journal;
  db?: TillDb;
  master?: MasterDataSnapshot;
  requireSupervisor?: (reason: string) => Promise<{ supervisorId: UserId } | null>;
  printEvent?: (e: JournalEvent, opts?: PrintOptions) => Promise<unknown>;
  /** Resolves an invoice that is not in this till's journal (another till's, via the hub). */
  lookupInvoice?: (invoiceId: InvoiceId) => Promise<LookedUpInvoice | null>;
  /** Default false. Another till's invoice needs the hub. */
  online?: boolean;
}

/**
 * Quantities already refunded per line, counted from `refund.issued` events (quantities, not money).
 * Events are de-duplicated by id, so the hub's copy of this till's own refund isn't counted twice.
 */
export function refundedQtyFrom(
  invoiceId: InvoiceId,
  events: readonly JournalEvent[],
): Record<string, number> {
  const seen = new Set<string>();
  const out: Record<string, number> = {};
  for (const e of events) {
    if (e.type !== 'refund.issued' || e.payload.originalInvoiceId !== invoiceId) continue;
    if (seen.has(e.eventId)) continue;
    seen.add(e.eventId);
    for (const l of e.payload.lines) out[l.lineId] = (out[l.lineId] ?? 0) + l.qty;
  }
  return out;
}

const remainingMessage = (
  invoice: Invoice,
  lines: Array<{ lineId: string; qty: number }>,
  refunded: Record<string, number>,
): string => {
  for (const r of lines) {
    const sold = invoice.lines.find((l) => l.lineId === r.lineId);
    const left = sold === undefined ? 0 : sold.qty - (refunded[r.lineId] ?? 0);
    if (r.qty > left) return `Can't refund more than was sold (${String(left)} left)`;
  }
  return "Can't refund more than was sold";
};

/**
 * Refund (part of) a completed sale. The amount to hand back comes only from core's `computeRefund`
 * (SC/PWD and service-charge reversal included); the till never does money maths. Order: validate and
 * pre-check with core, then supervisor PIN, then journal `refund.issued` (slip number from the till's
 * own refund series, or training), then print the slip in the background; a cash refund opens the
 * drawer (not in training).
 *
 * R1 refunds are a SINGLE payment of the refunded total (no split refunds); `payments` must add up to
 * core's `refunded.totalDue`. Allowed after the day's Z (that is the post-Z path).
 *
 * Returns the event, or null if the supervisor prompt was cancelled.
 */
export async function refund(
  invoiceId: InvoiceId,
  lines: Array<{ lineId: string; qty: number }>,
  reasonId: string,
  payments: Payment[],
  deps: RefundDeps,
): Promise<JournalEvent | null> {
  const j = deps.journal ?? defaultJournal();
  const db = deps.db ?? tillDb();
  const master = deps.master ?? getMasterData();
  if (master === null) throw refusal('NO_MASTER');
  const ask = deps.requireSupervisor ?? defaultRequireSupervisor;
  const print = deps.printEvent ?? defaultPrintEvent;

  const reason = master.voidReasons.find((r) => r.id === reasonId);
  if (reason === undefined || reason.kind !== 'refund' || !reason.active) {
    throw refusal('REASON_REQUIRED');
  }
  if (lines.length === 0) throw refusal('NOTHING_SELECTED');

  let original = await findInvoice(db, invoiceId);
  let other: LookedUpInvoice | null = null;
  if (original === null) {
    if (deps.online !== true) throw refusal('OFFLINE_OTHER_TILL');
    other = deps.lookupInvoice === undefined ? null : await deps.lookupInvoice(invoiceId);
    if (other === null) throw refusal('NOT_FOUND');
    original = other.invoice;
  }
  const invoice: Invoice = original;
  const hubSide = other;

  /** Quantities already refunded: from the working state (own invoices) or hub + local events. */
  const alreadyRefunded = async (): Promise<Record<string, number>> => {
    if (hubSide === null) return j.getState().invoicesById.get(invoiceId)?.refundedQty ?? {};
    const local = await db.journal.where('type').equals('refund.issued').toArray();
    return refundedQtyFrom(invoiceId, [...hubSide.adjustments, ...local]);
  };

  const state0 = j.getState();
  const voided =
    hubSide === null
      ? state0.invoicesById.get(invoiceId)?.voided === true
      : hubSide.adjustments.some(
          (e) => e.type === 'invoice.voided' && e.payload.invoiceId === invoiceId,
        );
  if (voided) throw refusal('ALREADY_VOIDED');
  if (invoice.training && !state0.inTraining) throw refusal('TRAINING_ONLY');
  if (!invoice.training && state0.inTraining) throw refusal('NOT_IN_TRAINING');

  const compute = (refunded: Record<string, number>): InvoiceTotals => {
    try {
      return computeRefund(invoice, lines, refunded);
    } catch (err) {
      if (err instanceof CoreError && err.code === 'REFUND_EXCEEDS_SOLD') {
        throw new RefundRefused('REFUND_EXCEEDS_SOLD', remainingMessage(invoice, lines, refunded));
      }
      throw err;
    }
  };

  const preview = compute(await alreadyRefunded());
  if (payments.length === 0 || sum(payments.map((p) => p.amount)) !== preview.totalDue) {
    throw refusal('PAYMENT_MISMATCH');
  }
  for (const p of payments) {
    const tender = master.tenderTypes.find((t) => t.id === p.tenderTypeId);
    if (tender?.requiresReference === true && (p.reference ?? '').trim() === '') {
      throw refusal('REFERENCE_REQUIRED');
    }
  }

  const sup = await ask(`Refund against invoice ${invoice.documentNo}`);
  if (sup === null) return null;

  const hubRefunded = hubSide === null ? null : await alreadyRefunded();
  let written: JournalEvent[];
  try {
    written = await j.appendEvents([
      {
        type: 'refund.issued',
        actorId: deps.actorId,
        payload: (s) => {
          // Re-computed against the state the append actually sees, so concurrent refunds can't exceed.
          const refunded = compute(
            hubRefunded ?? j.getState().invoicesById.get(invoiceId)?.refundedQty ?? {},
          );
          const slipKind = s.inTraining ? 'training' : 'refund';
          const slipNo = s.next(slipKind);
          return {
            originalInvoiceId: invoiceId,
            originalDocumentNo: invoice.documentNo,
            slipNo,
            slipDocumentNo: formatDocumentNo(slipKind, slipNo, master.till.invoiceSerialWidth),
            reasonId,
            supervisorId: sup.supervisorId,
            lines: lines.map((l) => ({ lineId: l.lineId, qty: l.qty })),
            refunded,
            payments,
          };
        },
      },
    ]);
  } catch (err) {
    if (
      err instanceof CoreError &&
      (err.code === 'TRAINING_ONLY' || err.code === 'NOT_IN_TRAINING')
    ) {
      throw refusal(err.code);
    }
    throw err;
  }
  const event = written[0];
  if (event === undefined) throw new Error('refund.issued was not written');

  const opensDrawer = payments.some(
    (p) => master.tenderTypes.find((t) => t.id === p.tenderTypeId)?.opensDrawer === true,
  );
  // Surfaced by the print queue / prompts, never by undoing the refund.
  void Promise.resolve(
    print(event, {
      kickDrawer: opensDrawer && !event.training,
      actorId: deps.actorId,
      ...(hubSide === null ? {} : { originalInvoice: invoice }),
    }),
  ).catch(() => undefined);
  return event;
}
