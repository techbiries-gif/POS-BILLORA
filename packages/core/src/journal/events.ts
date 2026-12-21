import { type Centavos } from '../money/centavos.js';
import {
  type BusinessDate,
  type BusinessId,
  type EventId,
  type InvoiceId,
  type IsoTimestamp,
  type StoreId,
  type TillId,
  type UserId,
} from '../catalog/types.js';
import {
  type Invoice,
  type InvoiceLine,
  type InvoiceTotals,
  type Payment,
} from '../invoice/types.js';
import { type SeriesKind } from '../invoice/serial.js';
import { type XReading, type ZReading } from '../readings/types.js';

export const EVENT_TYPES = Object.freeze([
  'till.initialized',
  'shift.opened',
  'shift.closed',
  'sale.completed',
  'line.voided',
  'invoice.voided',
  'refund.issued',
  'document.reprinted',
  'drawer.opened',
  'print.result',
  'training.started',
  'training.ended',
  'reading.x',
  'reading.z',
  'till.retired',
] as const);

/** The one event nothing may follow in a till's chain (sealed journal). */
export const TERMINAL_EVENT_TYPE = 'till.retired' as const satisfies EventType;

export const isTerminalEvent = (e: { type: string }): boolean => e.type === TERMINAL_EVENT_TYPE;

export type NoSaleReason = 'change' | 'count' | 'other';
export const NO_SALE_REASONS: readonly NoSaleReason[] = Object.freeze(['change', 'count', 'other']);
export const NO_SALE_NOTE_MAX = 60;

export type EventType = (typeof EVENT_TYPES)[number];

export interface PayloadByType {
  'till.initialized': {
    gtCarriedForward: Centavos;
    zCounterCarriedForward: number;
    gtResetCounter: number;
    nextSerials: Record<SeriesKind, number>;
  };
  'shift.opened': { shiftId: string; openingFloat: Centavos };
  'shift.closed': { shiftId: string; declaredCash: Centavos; expectedCash: Centavos };
  'sale.completed': { invoice: Invoice };
  'line.voided': {
    cartId: string;
    line: InvoiceLine;
    reasonId: string;
    reasonText?: string;
    supervisorId?: UserId;
  };
  'invoice.voided': {
    invoiceId: InvoiceId;
    invoiceDocumentNo: string;
    slipNo: number;
    slipDocumentNo: string;
    reasonId: string;
    supervisorId: UserId;
    reversed: InvoiceTotals;
    payments: Payment[];
  };
  'refund.issued': {
    originalInvoiceId: InvoiceId;
    originalDocumentNo: string;
    slipNo: number;
    slipDocumentNo: string;
    reasonId: string;
    supervisorId: UserId;
    lines: Array<{ lineId: string; qty: number }>;
    refunded: InvoiceTotals;
    payments: Payment[];
  };
  'document.reprinted': { sourceEventId: EventId; documentNo: string };
  'drawer.opened': {
    reason: 'no-sale' | 'sale' | 'void' | 'refund';
    supervisorId?: UserId;
    /** No-sale only: why the drawer was opened. Absent on older events and on sale/void/refund opens. */
    noSaleReason?: NoSaleReason;
    /** No-sale with noSaleReason 'other': short free text (max NO_SALE_NOTE_MAX characters). */
    note?: string;
    /**
     * No-sale only: the time printed on the "NO SALE" slip. Fixed before the slip is printed (the event is
     * only journaled once the print is confirmed), so the slip can be rebuilt byte-for-byte from the event.
     */
    slipAt?: IsoTimestamp;
    /**
     * What proves the drawer opened: 'printer' (the hub or helper reported the kick; also what an absent field
     * means) or 'cashier' (the cashier confirmed the print when the hub could not prove the kick).
     */
    evidence?: 'printer' | 'cashier';
  };
  'print.result': {
    sourceEventId: EventId;
    jobId: string;
    via: 'hub' | 'helper';
    status: 'printed' | 'failed' | 'uncertain';
  };
  'training.started': { supervisorId: UserId };
  'training.ended': { supervisorId: UserId };
  'reading.x': { reading: XReading };
  'reading.z': { reading: ZReading };
  /** Terminal: the till has sealed its journal; nothing may follow. */
  'till.retired': { lastInvoiceDocumentNo: string | null };
}

export interface JournalEnvelope<T extends EventType = EventType> {
  eventId: EventId; // UUIDv7, made by the till
  businessId: BusinessId;
  storeId: StoreId;
  tillId: TillId;
  seq: number; // per till, starts at 1, counts EVERY event type, gapless, never resets
  type: T;
  schemaVersion: 1;
  occurredAt: IsoTimestamp;
  businessDate: BusinessDate;
  actorId: UserId;
  training: boolean; // true for every event recorded while the till is in training mode
  payload: PayloadByType[T];
  prevHash: string; // hex sha-256 of the previous event of this till; GENESIS_HASH for seq 1
  hash: string; // hex sha-256(canonicalJson(envelope without `hash`))
}

export type JournalEvent = { [T in EventType]: JournalEnvelope<T> }[EventType];
export type UnsealedEvent = Omit<JournalEvent, 'seq' | 'prevHash' | 'hash'>;
