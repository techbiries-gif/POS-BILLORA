export type PinCheck = 'ok' | 'pin_invalid' | 'pin_weak';

/** 4-6 digits; rejects all-equal digits and straight ascending/descending runs. */
export const checkPin = (pin: string): PinCheck => {
  if (!/^\d{4,6}$/.test(pin)) return 'pin_invalid';
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((d, i) => d - (digits[i] ?? 0));
  const allSame = steps.every((s) => s === 0);
  const ascending = steps.every((s) => s === 1);
  const descending = steps.every((s) => s === -1);
  return allSame || ascending || descending ? 'pin_weak' : 'ok';
};
