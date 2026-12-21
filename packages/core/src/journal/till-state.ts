import { CoreError } from '../errors.js';
import { type Centavos } from '../money/centavos.js';
import { type BusinessDate, type InvoiceId } from '../catalog/types.js';
import { type SeriesKind } from '../invoice/serial.js';
import { GENESIS_HASH } from './chain.js';
import { type JournalEvent } from './events.js';

export interface TillState {
  lastSeq: number;
  lastHash: string;
  nextSerial: Record<SeriesKind, number>;
  xCounter: number; // X readings taken (live only)
  zCounter: number; // Z readings taken
  gtResetCounter: number; // times GT restarted at zero (reinstall/data loss)
  grandTotal: Centavos; // non-resettable accumulated grand total after last Z
  openBusinessDate: BusinessDate | null; // date with live sales not yet Z-read
  lastZBusinessDate: BusinessDate | null;
  inTraining: boolean;
  openShiftId: string | null;
  retired: boolean; // true once `till.retired` is applied; nothing may follow it
  retiredSeq: number | null; // seq of the terminal event
  invoicesById: Map<
    InvoiceId,
    {
      documentNo: string;
      businessDate: BusinessDate;
      training: boolean;
      voided: boolean;
      refundedQty: Record<string, number>;
    }
  >;
}

export const initialTillState = (): TillState => ({
  lastSeq: 0,
  lastHash: GENESIS_HASH,
  nextSerial: { invoice: 1, void: 1, refund: 1, training: 1 },
  xCounter: 0,
  zCounter: 0,
  gtResetCounter: 0,
  grandTotal: 0 as Centavos,
  openBusinessDate: null,
  lastZBusinessDate: null,
  inTraining: false,
  openShiftId: null,
  retired: false,
  retiredSeq: null,
  invoicesById: new Map(),
});

export const nextSerial = (state: TillState, kind: SeriesKind): number => state.nextSerial[kind];

/** Pure: returns a new state, never mutates `state`. Throws CoreError on chain or training violations. */
export const applyEvent = (state: TillState, e: JournalEvent): TillState => {
  if (state.retired) {
    throw new CoreError(
      'TILL_RETIRED',
      `Till journal is sealed at seq ${String(state.retiredSeq)}; ${e.type} refused`,
    );
  }
  if (e.seq !== state.lastSeq + 1 || e.prevHash !== state.lastHash) {
    throw new CoreError('CHAIN_BROKEN', `Event seq ${String(e.seq)} does not follow the chain`);
  }
  const isToggle = e.type === 'training.started' || e.type === 'training.ended';
  if (!isToggle && state.inTraining !== e.training) {
    throw new CoreError(e.training ? 'NOT_IN_TRAINING' : 'TRAINING_ONLY');
  }
  if ((e.type === 'reading.x' || e.type === 'reading.z') && state.inTraining) {
    throw new CoreError('TRAINING_ONLY', 'Readings are not allowed in training mode');
  }
  const next: TillState = {
    ...state,
    lastSeq: e.seq,
    lastHash: e.hash,
    nextSerial: { ...state.nextSerial },
    invoicesById: new Map(
      [...state.invoicesById].map(([k, v]) => [k, { ...v, refundedQty: { ...v.refundedQty } }]),
    ),
  };
  const series = (live: SeriesKind): SeriesKind => (e.training ? 'training' : live);
  switch (e.type) {
    case 'till.initialized': {
      if (state.lastSeq !== 0) {
        throw new CoreError('CHAIN_BROKEN', 'till.initialized must be the first event');
      }
      const p = e.payload;
      next.grandTotal = p.gtCarriedForward;
      next.zCounter = p.zCounterCarriedForward;
      next.gtResetCounter = p.gtResetCounter;
      next.nextSerial = { ...p.nextSerials };
      break;
    }
    case 'sale.completed': {
      const inv = e.payload.invoice;
      next.nextSerial[series('invoice')] = inv.serialNo + 1;
      if (!e.training) next.openBusinessDate = state.openBusinessDate ?? e.businessDate;
      next.invoicesById.set(inv.id, {
        documentNo: inv.documentNo,
        businessDate: e.businessDate,
        training: e.training,
        voided: false,
        refundedQty: {},
      });
      break;
    }
    case 'invoice.voided': {
      next.nextSerial[series('void')] = e.payload.slipNo + 1;
      const rec = next.invoicesById.get(e.payload.invoiceId);
      if (rec !== undefined) rec.voided = true;
      break;
    }
    case 'refund.issued': {
      next.nextSerial[series('refund')] = e.payload.slipNo + 1;
      const rec = next.invoicesById.get(e.payload.originalInvoiceId);
      if (rec !== undefined) {
        for (const l of e.payload.lines) {
          rec.refundedQty[l.lineId] = (rec.refundedQty[l.lineId] ?? 0) + l.qty;
        }
      }
      break;
    }
    case 'shift.opened':
      next.openShiftId = e.payload.shiftId;
      break;
    case 'shift.closed':
      next.openShiftId = null;
      break;
    case 'training.started':
      if (state.inTraining) throw new CoreError('TRAINING_ONLY', 'Already in training mode');
      next.inTraining = true;
      break;
    case 'training.ended':
      if (!state.inTraining) throw new CoreError('NOT_IN_TRAINING', 'Not in training mode');
      next.inTraining = false;
      break;
    case 'reading.x':
      next.xCounter = state.xCounter + 1;
      break;
    case 'reading.z': {
      const r = e.payload.reading;
      next.grandTotal = r.newGrandTotal;
      next.zCounter = r.zCounter;
      next.gtResetCounter = r.gtResetCounter;
      next.openBusinessDate = null;
      next.lastZBusinessDate = r.businessDate;
      break;
    }
    case 'till.retired':
      next.retired = true;
      next.retiredSeq = e.seq;
      break;
    case 'line.voided':
    case 'document.reprinted':
    case 'drawer.opened':
    case 'print.result':
      break;
  }
  return next;
};

export const foldTillState = (events: readonly JournalEvent[]): TillState =>
  events.reduce(applyEvent, initialTillState());
