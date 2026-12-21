import { describe, it, expect } from 'vitest';
import { centavos, settlePayments, suggestCash, type Payment } from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';

const c = centavos;
const tenders = sampleMaster().tenderTypes;
const pay = (tenderTypeId: string, amount: number, reference?: string): Payment => {
  const t = tenders.find((x) => x.id === tenderTypeId);
  if (t === undefined) throw new Error('fixture tender missing');
  return { tenderTypeId, kind: t.kind, amount: c(amount), ...(reference ? { reference } : {}) };
};

describe('settlePayments', () => {
  // Round 5: service charge is VATable, so ADOBO x2 + RICE x2 DINE IN totalDue is 65999.
  it('reports remaining when short, never throws', () => {
    expect(settlePayments(c(65999), [pay('tender-cash', 50000)], tenders)).toEqual({
      paid: 50000,
      remaining: 15999,
      change: 0,
    });
  });
  it('gives change from cash overpay', () => {
    expect(settlePayments(c(65999), [pay('tender-cash', 70000)], tenders)).toEqual({
      paid: 70000,
      remaining: 0,
      change: 4001,
    });
  });
  it('caps change at the cash amount (non-cash overpay gives no change)', () => {
    expect(settlePayments(c(65999), [pay('tender-card', 70000, 'R1')], tenders).change).toBe(0);
  });
});

describe('suggestCash', () => {
  it('exact then next 50/100/500/1000 above due, deduplicated', () => {
    expect(suggestCash(c(65999))).toEqual([65999, 70000, 100000]);
    expect(suggestCash(c(70000))).toEqual([70000, 100000]);
    expect(suggestCash(c(0))).toEqual([0]);
  });
});
