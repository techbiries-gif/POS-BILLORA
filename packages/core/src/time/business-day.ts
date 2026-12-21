import { CoreError } from '../errors.js';
import { type BusinessDate, type IsoTimestamp } from '../catalog/types.js';

import { PH_OFFSET_MS } from './manila.js';

const CUTOFF_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Business date (Asia/Manila, fixed UTC+08:00) of an instant, given the store's fixed cut-off 'HH:MM'. */
export function businessDateFor(at: IsoTimestamp, cutoff: string): BusinessDate {
  const m = CUTOFF_RE.exec(cutoff);
  if (m === null) throw new CoreError('INVALID_MASTER_DATA', `Invalid cut-off: ${cutoff}`);
  const cutoffMs = (Number(m[1]) * 60 + Number(m[2])) * 60 * 1000;
  const utc = Date.parse(at);
  if (Number.isNaN(utc)) throw new CoreError('INVALID_MASTER_DATA', `Invalid timestamp: ${at}`);
  const shifted = new Date(utc + PH_OFFSET_MS - cutoffMs);
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/**
 * Blocks selling on a new business day until the previous day's Z reading is taken (Z_REQUIRED),
 * and blocks selling on a business day whose Z reading is already taken (Z_DONE_FOR_DAY): a sale
 * after the Z would reopen the day and the Z could never be repeated. Training is exempt.
 */
export function assertCanSell(
  state: {
    inTraining: boolean;
    openBusinessDate: BusinessDate | null;
    lastZBusinessDate: BusinessDate | null;
  },
  businessDate: BusinessDate,
): void {
  if (state.inTraining) return;
  if (state.lastZBusinessDate !== null && businessDate <= state.lastZBusinessDate) {
    throw new CoreError(
      'Z_DONE_FOR_DAY',
      `Z reading already taken for ${state.lastZBusinessDate}; no sale on ${businessDate}`,
    );
  }
  if (state.openBusinessDate !== null && state.openBusinessDate < businessDate) {
    throw new CoreError(
      'Z_REQUIRED',
      `Z reading required for ${state.openBusinessDate} before selling on ${businessDate}`,
    );
  }
}
