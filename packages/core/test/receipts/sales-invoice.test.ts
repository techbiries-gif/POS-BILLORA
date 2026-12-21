import { describe, it, expect } from 'vitest';
import {
  buildInvoice,
  bp,
  centavos,
  renderText,
  type Cart,
  type Invoice,
  type Payment,
  type ScPwdDetails,
} from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';
import { salesInvoiceDoc } from '../../src/receipts/sales-invoice.js';

const master = sampleMaster();
const cashPay = (amount: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(amount),
});
const cart = (cat: string, lines: Array<[string, number, number?]>, diners = 0): Cart => ({
  cartId: 'c1',
  salesCategoryId: cat,
  diners,
  lines: lines.map(([pluId, qty, open], i) => ({
    lineId: `L${String(i)}`,
    pluId,
    qty,
    ...(open === undefined ? {} : { openPrice: centavos(open) }),
  })),
});
const base = {
  master,
  id: 'inv-1',
  serialNo: 12,
  businessDate: '2026-12-07',
  issuedAt: '2026-12-07T04:34:56.000Z',
  cashierId: 'user-1001',
  training: false,
};
const sc: ScPwdDetails = {
  holders: [{ kind: 'SC', idNo: 'SC-12345', name: 'Lola Basyang' }],
  coverage: { mode: 'whole-bill' },
};
const scInvoice = (training = false): Invoice =>
  buildInvoice({
    ...base,
    training,
    cart: cart('cat-take-out', [['plu-open', 1, 100000]]),
    scPwd: sc,
    payments: [cashPay(71428)],
  });
const plain = (): Invoice =>
  buildInvoice({
    ...base,
    cart: cart('cat-take-out', [['plu-open', 1, 100000]]),
    payments: [cashPay(100000)],
  });
const dineIn = (): Invoice =>
  buildInvoice({
    ...base,
    cart: cart(
      'cat-dine-in',
      [
        ['plu-adobo', 2],
        ['plu-rice', 2],
      ],
      2,
    ),
    payments: [cashPay(70000)],
  });
const text = (inv: Invoice, w: 42 | 48 = 48, reprint = false): string[] =>
  renderText(salesInvoiceDoc(inv, master, { reprint }), { width: w });

describe('salesInvoiceDoc', () => {
  it('snapshots the note-example SC invoice at 48 and 42', () => {
    expect(text(scInvoice(), 48).join('\n')).toMatchSnapshot();
    expect(text(scInvoice(), 42).join('\n')).toMatchSnapshot();
  });
  it('shows the SC numbers', () => {
    const t = text(scInvoice()).join('\n');
    expect(t).toContain('SALES INVOICE');
    expect(t).toContain('714.28');
    expect(t).toContain('178.57');
    expect(t).toContain('892.85');
    expect(t).toContain('VAT REG TIN 000-123-456-00001');
    expect(t).toContain('SI No. 0000000012');
    expect(t).toContain('2026-12-07 12:34');
    expect(t).toContain('Ana Cruz');
    expect(t).toContain('Less SC Disc 20%');
  });
  it('plain 1,000 invoice shows 892.85 and 107.15', () => {
    const t = text(plain()).join('\n');
    expect(t).toContain('892.85');
    expect(t).toContain('107.15');
    expect(t).not.toContain('Service Charge');
    expect(t).toContain('VAT-Exempt Sales');
    expect(t).toContain('Zero-Rated Sales');
  });
  it('DINE IN shows service charge, its VAT and VAT amount', () => {
    const t = text(dineIn()).join('\n');
    expect(t).toContain('Service Charge 10%');
    expect(t).toContain('53.57');
    expect(t).toContain('VAT on Service Charge');
    expect(t).toContain('6.42');
    expect(t).toContain('659.99');
    expect(t).toContain('Diners');
  });
  it('reprint doc has REPRINT twice', () => {
    const t = text(plain(), 48, true).filter((l) => l.includes('REPRINT'));
    expect(t).toHaveLength(2);
    expect(text(plain()).some((l) => l.includes('REPRINT'))).toBe(false);
  });
  it('training doc: banner twice, no title, no SI No.', () => {
    const t = text(scInvoice(true));
    expect(t.filter((l) => l.includes('TRAINING - NOT A SALES INVOICE'))).toHaveLength(2);
    expect(t.some((l) => l.trim() === 'SALES INVOICE')).toBe(false);
    expect(t.some((l) => l.includes('SI No.'))).toBe(false);
    expect(t.join('\n')).toContain('Training No. T-000012');
  });
  it('no line exceeds width', () => {
    for (const w of [42, 48] as const) {
      for (const inv of [scInvoice(), plain(), dineIn(), scInvoice(true)]) {
        for (const l of text(inv, w, true)) expect(l.length).toBeLessThanOrEqual(w);
      }
    }
  });
  it('two-holder per-head invoice prints two signature lines', () => {
    const inv = buildInvoice({
      ...base,
      cart: cart('cat-take-out', [['plu-open', 1, 100000]], 4),
      scPwd: {
        holders: [
          { kind: 'SC', idNo: 'SC-1', name: 'Lola A' },
          { kind: 'PWD', idNo: 'PWD-2', name: 'Kuya B', tin: '123456789' },
        ],
        coverage: { mode: 'per-head', diners: 4 },
      },
      payments: [cashPay(100000)],
    });
    const t = text(inv);
    expect(t.filter((l) => l.startsWith('Signature:'))).toHaveLength(2);
    expect(t.join('\n')).toContain('Less PWD Disc 20%');
    expect(t.join('\n')).toContain('Less SC Disc 20%');
  });
  it('a reprint prints the sale-time rates, not the current master data rates', () => {
    const inv = buildInvoice({
      ...base,
      cart: cart('cat-dine-in', [['plu-adobo', 2]], 2),
      payments: [cashPay(100000)],
    });
    const scInv = scInvoice();
    const changed = {
      ...master,
      taxSettings: {
        ...master.taxSettings,
        vatRateBp: bp(1000),
        scDiscountBp: bp(1500),
        pwdDiscountBp: bp(1500),
      },
      salesCategories: master.salesCategories.map((c) =>
        c.id === 'cat-dine-in' ? { ...c, serviceChargeBp: bp(500) } : c,
      ),
    };
    const out = renderText(salesInvoiceDoc(inv, changed, { reprint: true }), { width: 48 }).join(
      '\n',
    );
    expect(out).toContain('Service Charge 10%');
    expect(out).toContain('VAT Amount (12%)');
    const scOut = renderText(salesInvoiceDoc(scInv, changed, { reprint: true }), {
      width: 48,
    }).join('\n');
    expect(scOut).toContain('Less SC Disc 20%');
    expect(out).not.toMatch(/Service Charge 5%|VAT Amount \(10%\)/);
    expect(scOut).not.toContain('Disc 15%');
    // an invoice with no snapshot (legacy) falls back to the current settings
    const { pricingBasis: _drop, ...legacy } = inv;
    void _drop;
    const old = renderText(salesInvoiceDoc(legacy as Invoice, changed, { reprint: true }), {
      width: 48,
    }).join('\n');
    expect(old).toContain('VAT Amount (10%)');
    expect(old).toContain('Service Charge 5%');
  });
});
