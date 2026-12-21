export type CoreErrorCode =
  | 'INVALID_MONEY'
  | 'UNKNOWN_PLU'
  | 'UNKNOWN_TILL'
  | 'NO_PRICE'
  | 'OPEN_PRICE_REQUIRED'
  | 'PAYMENT_SHORT'
  | 'INVALID_SC_PWD'
  | 'Z_REQUIRED'
  | 'Z_DONE_FOR_DAY'
  | 'ALREADY_VOIDED'
  | 'REFUND_EXCEEDS_SOLD'
  | 'SUPERVISOR_REQUIRED'
  | 'CHAIN_BROKEN'
  | 'INVALID_MASTER_DATA'
  | 'OVERPAY_NON_CASH'
  | 'VOID_AFTER_Z'
  | 'TRAINING_ONLY'
  | 'NOT_IN_TRAINING'
  | 'INVALID_PIN_HASH'
  | 'NOT_PRINTABLE'
  | 'REFERENCE_REQUIRED'
  | 'TILL_RETIRED';

export class CoreError extends Error {
  override readonly name = 'CoreError';

  constructor(
    public readonly code: CoreErrorCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}
