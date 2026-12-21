import {
  buildInvoice,
  CoreError,
  settlePayments,
  type Invoice,
  type JournalEvent,
  type MasterDataSnapshot,
  type Payment,
  type UserId,
} from '../core';
import { journal as defaultJournal, type Journal } from '../db/journal';
import { uuidv7 } from '../ids';
import { printEvent as defaultPrintEvent, type PrintOptions } from '../print/printer';
import { sellingGate, zDoneText, type SellingGate } from '../shift/businessDay';
import { cartStore as defaultCartStore, type CartStore } from './cartStore';

export type SaleRefusal =
  | 'NO_BILL'
  | 'NOT_SELLABLE'
  | 'PAYMENT_SHORT'
  | 'REFERENCE_REQUIRED'
  | 'OVERPAY_NON_CASH'
  | 'UNKNOWN_TENDER';

/** A sale the till will not record; the message is safe to show the cashier. Nothing was written. */
export class SaleRefused extends Error {
  constructor(
    public readonly code: SaleRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'SaleRefused';
  }
}

export interface CompleteSaleDeps {
  journal?: Journal;
  cart?: CartStore;
  /** Override the snapshot the bill is priced against (default: the cart's own snapshot). */
  master?: MasterDataSnapshot;
  actorId: UserId;
  now?: () => Date;
  newInvoiceId?: () => string;
  printEvent?: (e: JournalEvent, opts?: PrintOptions) => Promise<unknown>;
  /** Test seam; default `sellingGate(now)`. */
  gate?: (now: Date) => SellingGate;
}

const refusalFor = (err: CoreError): SaleRefused | null => {
  switch (err.code) {
    case 'PAYMENT_SHORT':
      return new SaleRefused('PAYMENT_SHORT', 'The payments do not cover the amount due');
    case 'REFERENCE_REQUIRED':
      return new SaleRefused('REFERENCE_REQUIRED', 'Enter the reference for this payment');
    case 'OVERPAY_NON_CASH':
      return new SaleRefused(
        'OVERPAY_NON_CASH',
        'Only cash can be over the amount due — no change is given on this tender',
      );
    default:
      return null;
  }
};

const trimReference = (p: Payment): Payment => {
  const ref = p.reference?.trim() ?? '';
  const base: Payment = { tenderTypeId: p.tenderTypeId, kind: p.kind, amount: p.amount };
  return ref === '' ? base : { ...base, reference: ref };
};

/**
 * Record a sale. The `sale.completed` event is journaled (durable) first; only then is the draft
 * cleared and the receipt printed in the background. A print failure never undoes the sale.
 */
export async function completeSale(payments: Payment[], deps: CompleteSaleDeps): Promise<Invoice> {
  const j = deps.journal ?? defaultJournal();
  const cart = deps.cart ?? defaultCartStore();
  const now = deps.now ?? (() => new Date());
  const view = cart.getView();
  if (view === null || view.cart.lines.every((l) => l.voided === true)) {
    throw new SaleRefused('NO_BILL', 'There is nothing on the bill');
  }
  const master = deps.master ?? view.master;
  const gate = (deps.gate ?? ((d: Date) => sellingGate(d)))(now());
  if (!gate.ok) {
    throw new SaleRefused(
      'NOT_SELLABLE',
      gate.reason === 'z-pending'
        ? `Business day ${gate.day} is not closed — run the Z reading before selling`
        : gate.reason === 'z-done'
          ? zDoneText(gate.cutoff)
          : "This device's clock is behind the last transaction — ask a supervisor",
    );
  }

  const clean = payments.map(trimReference);
  for (const p of clean) {
    const t = master.tenderTypes.find((x) => x.id === p.tenderTypeId);
    if (t === undefined)
      throw new SaleRefused('UNKNOWN_TENDER', 'That payment type is not available');
    if (t.requiresReference && p.reference === undefined) {
      throw new SaleRefused('REFERENCE_REQUIRED', `${t.name} needs a reference`);
    }
  }
  const settled = settlePayments(view.quote.totals.totalDue, clean, master.tenderTypes);
  if (settled.remaining > 0) {
    throw new SaleRefused('PAYMENT_SHORT', 'The payments do not cover the amount due');
  }

  const invoiceId = (deps.newInvoiceId ?? uuidv7)();
  let written: JournalEvent[];
  try {
    written = await j.appendEvents([
      {
        type: 'sale.completed',
        actorId: deps.actorId,
        payload: (s) => ({
          invoice: buildInvoice({
            cart: view.cart,
            master,
            ...(view.scPwd === null ? {} : { scPwd: view.scPwd }),
            payments: clean,
            id: invoiceId as Invoice['id'],
            serialNo: s.next(s.inTraining ? 'training' : 'invoice'),
            businessDate: s.businessDate,
            issuedAt: s.occurredAt,
            cashierId: deps.actorId,
            training: s.inTraining,
          }),
        }),
      },
    ]);
  } catch (err) {
    if (err instanceof CoreError) throw refusalFor(err) ?? err;
    throw err;
  }
  const event = written[0];
  if (event === undefined) throw new Error('sale.completed was not written');
  const invoice = (event.payload as { invoice: Invoice }).invoice;

  cart.clear(); // the sale is journaled; the draft must not be rung again

  const opensDrawer = clean.some(
    (p) => master.tenderTypes.find((t) => t.id === p.tenderTypeId)?.opensDrawer === true,
  );
  const print = deps.printEvent ?? defaultPrintEvent;
  void Promise.resolve()
    .then(() => print(event, { kickDrawer: opensDrawer && !invoice.training }))
    .catch(() => undefined); // surfaced by the print queue / unprinted banner, never by undoing the sale
  return invoice;
}
