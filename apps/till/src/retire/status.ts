/**
 * Retiring a till (round 8): the till reads its own lifecycle status from master data (the hub refreshes
 * it like the rest). While `retiring` it refuses to START a new sale; everything else keeps working.
 */
import { tillStatus, type MasterDataSnapshot, type TillStatus } from '../core';
import { getMasterData, useMasterData } from '../sync/masterData';

export const RETIRING_NO_SALES_TEXT = 'This till is being retired. No new sales.';
export const RETIRING_NO_SHIFTS_TEXT = 'This till is being retired. No new shifts.';
export const RETIRING_CLOSE_SHIFT_TEXT = 'Close the shift to finish retiring this till.';

/** `active` when there is no master data yet (nothing can be sold then anyway). */
export const statusOf = (m: MasterDataSnapshot | null): TillStatus =>
  m === null ? 'active' : tillStatus(m.till);

export const currentTillStatus = (): TillStatus => statusOf(getMasterData());

/** The till may start a new sale only while it is `active`. */
export const canStartSale = (): boolean => currentTillStatus() === 'active';

export const useTillStatus = (): TillStatus => statusOf(useMasterData());

/** Thrown by the cart when an empty cart is asked for its first line while the till is retiring. */
export class SaleBlockedError extends Error {
  constructor(message = RETIRING_NO_SALES_TEXT) {
    super(message);
    this.name = 'SaleBlockedError';
  }
}
