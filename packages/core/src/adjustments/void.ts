import { CoreError } from '../errors.js';
import { type UserId } from '../catalog/types.js';
import { type Invoice, type InvoiceTotals } from '../invoice/types.js';
import { type TillState } from '../journal/till-state.js';

export const canVoidLine = (
  line: { sentToKitchen?: boolean },
  supervisorId?: UserId,
): { ok: boolean; needsSupervisor: boolean } => {
  const needsSupervisor = line.sentToKitchen === true;
  return {
    ok: !needsSupervisor || (supervisorId !== undefined && supervisorId !== ''),
    needsSupervisor,
  };
};

export const voidInvoice = (
  state: TillState,
  invoice: Invoice,
  _reasonId: string,
  supervisorId: UserId,
): { reversed: InvoiceTotals } => {
  if (supervisorId === '') throw new CoreError('SUPERVISOR_REQUIRED');
  const record = state.invoicesById.get(invoice.id);
  if (record?.voided === true) throw new CoreError('ALREADY_VOIDED');
  if (record !== undefined && Object.keys(record.refundedQty).length > 0) {
    throw new CoreError('ALREADY_VOIDED', 'invoice has refunds; refund the rest instead');
  }
  if (invoice.training && !state.inTraining) throw new CoreError('TRAINING_ONLY');
  if (!invoice.training && state.inTraining) throw new CoreError('NOT_IN_TRAINING');
  if (
    !invoice.training &&
    state.lastZBusinessDate !== null &&
    invoice.businessDate <= state.lastZBusinessDate
  ) {
    throw new CoreError('VOID_AFTER_Z');
  }
  return { reversed: { ...invoice.totals } };
};
