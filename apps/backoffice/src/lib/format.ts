import { formatPesos, type Centavos } from '@pos-base/core';

/** Cloud money is integer centavos; bigint columns may arrive as strings, so coerce first. */
export function toCentavos(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Centavos as pesos with the peso sign, e.g. 125000 -> ₱1,250.00. */
export function pesos(c: unknown): string {
  return formatPesos(toCentavos(c) as Centavos, { peso: true });
}
