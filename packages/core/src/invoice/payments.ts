import { ZERO, add, centavos, sub, sum, type Centavos } from '../money/centavos.js';
import { type TenderType } from '../catalog/types.js';
import { type Payment } from './types.js';

/** Overpay beyond what cash-like tenders can return is not change; callers decide how to treat it. */
export const settlePayments = (
  totalDue: Centavos,
  payments: Payment[],
  tenders: TenderType[],
): { paid: Centavos; remaining: Centavos; change: Centavos } => {
  const paid = sum(payments.map((p) => p.amount));
  if (paid < totalDue) return { paid, remaining: sub(totalDue, paid), change: ZERO };
  const overpay = sub(paid, totalDue);
  const changeable = payments.reduce(
    (acc, p) =>
      tenders.find((t) => t.id === p.tenderTypeId)?.allowsChange === true
        ? add(acc, p.amount)
        : acc,
    ZERO,
  );
  return { paid, remaining: ZERO, change: overpay <= changeable ? overpay : ZERO };
};

const DENOMINATIONS = [5000, 10000, 50000, 100000]; // ₱50 / ₱100 / ₱500 / ₱1,000

/** Exact amount, then the next ₱50/₱100/₱500/₱1,000 multiple above due, deduplicated. */
export const suggestCash = (due: Centavos): Centavos[] => {
  const out: Centavos[] = [due];
  for (const d of DENOMINATIONS) {
    const next = centavos(Math.ceil(due / d) * d);
    if (!out.includes(next)) out.push(next);
  }
  return out;
};
