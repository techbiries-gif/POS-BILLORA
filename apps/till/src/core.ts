/**
 * Till's re-export of @pos-base/core names.
 * This is the ONLY src file allowed to import @pos-base/core directly.
 * All other src files import from ./core.ts.
 */

// Money
export type { Centavos } from '@pos-base/core';
export { centavos, parsePesos, formatPesos } from '@pos-base/core';

// Master data
export type {
  MasterDataSnapshot,
  Plu,
  SalesCategory,
  TenderType,
  VoidReason,
  StaffUser,
  PrinterRecord,
} from '@pos-base/core';

// Cart and invoice
export type {
  Cart,
  CartLine,
  ScPwdDetails,
  ScPwdHolder,
  Invoice,
  InvoiceTotals,
  Payment,
} from '@pos-base/core';
export {
  quoteCart,
  buildInvoice,
  settlePayments,
  suggestCash,
  formatDocumentNo,
} from '@pos-base/core';

// Journal
export type {
  JournalEvent,
  EventType,
  PayloadByType,
  UnsealedEvent,
  EnvelopeArgs,
} from '@pos-base/core';
export { makeEvent, sealEvent, verifyChain, validateEvent, GENESIS_HASH } from '@pos-base/core';

// State and time
export type { TillState } from '@pos-base/core';
export {
  initialTillState,
  applyEvent,
  foldTillState,
  nextSerial,
  businessDateFor,
  formatManila,
  assertCanSell,
} from '@pos-base/core';

// Adjustments
export { canVoidLine, voidInvoice, computeRefund } from '@pos-base/core';

// Readings
export type { XReading, ZReading } from '@pos-base/core';
export { computeXReading, computeZReading, computeShiftCash } from '@pos-base/core';

// Auth
export { verifyPin } from '@pos-base/core';

// Printing
export type { PrintDoc } from '@pos-base/core';
export { printDocFor, renderBytes, renderText } from '@pos-base/core';

// Errors
export type { CoreErrorCode } from '@pos-base/core';
export { CoreError } from '@pos-base/core';

// === Added beyond plan list ===

// Types
export type {
  TillStatus,
  InvoiceLine,
  SeriesKind,
  TenderKind,
  UserId,
  EventId,
  InvoiceId,
  TillId,
  StoreId,
  BusinessId,
  BusinessDate,
  IsoTimestamp,
  PrintBlock,
  ChainResult,
} from '@pos-base/core';

// Values
export {
  tillStatus,
  validateMasterData,
  EVENT_TYPES,
  add,
  sub,
  sum,
  ZERO,
  resolveLinePrice,
} from '@pos-base/core';

// No sale
export type { NoSaleReason } from '@pos-base/core';
export { NO_SALE_NOTE_MAX, NO_SALE_REASONS, NO_SALE_REASON_LABEL } from '@pos-base/core';
