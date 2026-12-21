import { type MasterDataSnapshot } from '../catalog/types.js';
import { type InvoiceId } from '../catalog/types.js';
import { CoreError } from '../errors.js';
import { type PrintDoc } from '../escpos/doc.js';
import { type Invoice } from '../invoice/types.js';
import { type JournalEvent } from '../journal/events.js';
import { adjustmentSlipDoc } from './adjustment-slip.js';
import { noSaleSlipDoc } from './no-sale-slip.js';
import { readingReportDoc } from './reading-report.js';
import { salesInvoiceDoc } from './sales-invoice.js';

/**
 * The only way tills, hubs and helpers turn a journal event into a printable document.
 * `kickDrawer` appends one drawer block after the cut (drawer.opened is already just that block).
 */
export const printDocFor = (
  e: JournalEvent,
  ctx: {
    master: MasterDataSnapshot;
    invoiceById: (id: InvoiceId) => Invoice | undefined;
  },
  opts: { reprint: boolean; kickDrawer?: boolean },
): PrintDoc => {
  const kick: PrintDoc = opts.kickDrawer === true ? [{ kind: 'drawer' }] : [];
  switch (e.type) {
    case 'sale.completed':
      return [...salesInvoiceDoc(e.payload.invoice, ctx.master, opts), ...kick];
    case 'invoice.voided':
    case 'refund.issued': {
      const id = e.type === 'invoice.voided' ? e.payload.invoiceId : e.payload.originalInvoiceId;
      const original = ctx.invoiceById(id);
      if (original === undefined)
        throw new CoreError('NOT_PRINTABLE', 'original invoice not found');
      return [...adjustmentSlipDoc(e, original, ctx.master, opts), ...kick];
    }
    case 'reading.x':
    case 'reading.z':
      return [...readingReportDoc(e.payload.reading, ctx.master, opts), ...kick];
    case 'drawer.opened':
      // A no-sale open prints its own slip (the kick rides with it, only when asked); every other open,
      // and older no-sale events without a reason, are just the drawer block.
      if (e.payload.reason === 'no-sale' && e.payload.noSaleReason !== undefined)
        return [...noSaleSlipDoc(e, ctx.master, opts), ...kick];
      return [{ kind: 'drawer' }];
    default:
      throw new CoreError('NOT_PRINTABLE', `${e.type} is not printable`);
  }
};
