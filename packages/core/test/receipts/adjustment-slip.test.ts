import { describe, it, expect } from 'vitest';
import {
  bp,
  buildInvoice,
  centavos,
  computeRefund,
  makeEvent,
  renderText,
  sealEvent,
  voidInvoice,
  type Cart,
  type Invoice,
  type JournalEvent,
  type Payment,
} from '../../src/index.js';
import { sampleMaster } from '../../src/testing/index.js';
import { adjustmentSlipDoc } from '../../src/receipts/adjustment-slip.js';

const master = sampleMaster();
const cashPay = (amount: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(amount),
});
const cart = (cat: string, lines: Array<[string, number, number?]>): Cart => ({
  cartId: 'c1',
  salesCategoryId: cat,
  diners: 0,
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
  serialNo: 1,
  businessDate: '2026-12-07',
  issuedAt: '2026-12-07T12:34:56.000+08:00',
  cashierId: 'user-1001',
  training: false,
};
const noteInvoice = (training = false): Invoice =>
  buildInvoice({
    ...base,
    training,
    cart: cart('cat-take-out', [['plu-open', 1, 100000]]),
    scPwd: {
      holders: [{ kind: 'SC', idNo: 'SC-12345', name: 'Lola Basyang' }],
      coverage: { mode: 'whole-bill' },
    },
    payments: [cashPay(71428)],
  });
const adoboInvoice = (): Invoice =>
  buildInvoice({
    ...base,
    cart: cart('cat-take-out', [
      ['plu-adobo', 2],
      ['plu-rice', 1],
    ]),
    payments: [cashPay(53000)],
  });
const env = (training: boolean) => ({
  eventId: 'e-1',
  businessId: 'biz-1',
  storeId: 'store-1',
  tillId: 'till-1',
  occurredAt: '2026-12-07T05:05:09.000Z',
  businessDate: '2026-12-07',
  actorId: 'user-1001',
  training,
});
const voidEvent = (inv: Invoice): Extract<JournalEvent, { type: 'invoice.voided' }> => {
  const { reversed } = voidInvoice(
    {
      invoicesById: new Map(),
      inTraining: inv.training,
      lastZBusinessDate: null,
    } as unknown as Parameters<typeof voidInvoice>[0],
    inv,
    'void-customer-changed',
    'user-2001',
  );
  return sealEvent(
    null,
    makeEvent(
      'invoice.voided',
      {
        invoiceId: inv.id,
        invoiceDocumentNo: inv.documentNo,
        slipNo: inv.training ? 3 : 1,
        slipDocumentNo: inv.training ? 'T-000003' : '0000000001',
        reasonId: 'void-customer-changed',
        supervisorId: 'user-2001',
        reversed,
        payments: inv.payments,
      },
      env(inv.training),
    ),
  ) as Extract<JournalEvent, { type: 'invoice.voided' }>;
};
const refundEvent = (inv: Invoice): Extract<JournalEvent, { type: 'refund.issued' }> => {
  const lines = [{ lineId: 'L0', qty: 1 }];
  const refunded = computeRefund(inv, lines, {});
  return sealEvent(
    null,
    makeEvent(
      'refund.issued',
      {
        originalInvoiceId: inv.id,
        originalDocumentNo: inv.documentNo,
        slipNo: 1,
        slipDocumentNo: '0000000001',
        reasonId: 'void-damaged',
        supervisorId: 'user-2001',
        lines,
        refunded,
        payments: [cashPay(Number(refunded.totalDue))],
      },
      env(false),
    ),
  ) as Extract<JournalEvent, { type: 'refund.issued' }>;
};
const render = (
  e: Extract<JournalEvent, { type: 'invoice.voided' | 'refund.issued' }>,
  inv: Invoice,
  w: 42 | 48 = 48,
  reprint = false,
): string[] => renderText(adjustmentSlipDoc(e, inv, master, { reprint }), { width: w });

describe('adjustmentSlipDoc', () => {
  it('snapshots the void of the note invoice at 48 and 42', () => {
    const inv = noteInvoice();
    expect(render(voidEvent(inv), inv, 48).join('\n')).toMatchSnapshot();
    expect(render(voidEvent(inv), inv, 42).join('\n')).toMatchSnapshot();
  });
  it('snapshots the 1-of-2 ADOBO refund at 48 and 42', () => {
    const inv = adoboInvoice();
    expect(render(refundEvent(inv), inv, 48).join('\n')).toMatchSnapshot();
    expect(render(refundEvent(inv), inv, 42).join('\n')).toMatchSnapshot();
  });
  it('void slip carries references, names and signatures', () => {
    const inv = noteInvoice();
    const t = render(voidEvent(inv), inv).join('\n');
    expect(t).toContain('VOID SLIP');
    expect(t).toContain('Ref SI No. 0000000001');
    expect(t).toContain('Void Slip No. 0000000001');
    expect(t).toContain('2026-12-07 13:05');
    expect(t).toContain('Customer changed order');
    expect(t).toContain('Ben Santos');
    expect(t).toContain('Ana Cruz');
    expect(t).toContain('TOTAL VOIDED');
    expect(t).toContain('714.28');
    expect(t).toContain('Customer');
    expect(t).toContain('Supervisor');
  });
  it('refund slip lists the refunded quantity and total 240.00', () => {
    const inv = adoboInvoice();
    const e = refundEvent(inv);
    expect(e.payload.refunded.totalDue).toBe(24000);
    const t = render(e, inv).join('\n');
    expect(t).toContain('REFUND SLIP');
    expect(t).toContain('Refund Slip No. 0000000001');
    expect(t).toContain('1 x ');
    expect(t).toContain('TOTAL REFUNDED');
    expect(t).toContain('240.00');
  });
  it('training void has banners and no live slip number', () => {
    const inv = noteInvoice(true);
    const t = render(voidEvent(inv), inv);
    expect(t.filter((l) => l.includes('TRAINING - NOT A SALES INVOICE'))).toHaveLength(2);
    expect(t.join('\n')).toContain('Training No. T-000003');
    expect(t.some((l) => l.includes('Void Slip No.'))).toBe(false);
    expect(t.join('\n')).not.toContain('0000000001');
  });
  it('reprint banners appear twice only when reprinting', () => {
    const inv = noteInvoice();
    expect(render(voidEvent(inv), inv, 48, true).filter((l) => l.includes('REPRINT'))).toHaveLength(
      2,
    );
    expect(render(voidEvent(inv), inv).some((l) => l.includes('REPRINT'))).toBe(false);
  });
  it('no line exceeds width', () => {
    for (const w of [42, 48] as const) {
      for (const inv of [noteInvoice(), noteInvoice(true), adoboInvoice()]) {
        const e = inv.lines.length > 1 ? refundEvent(inv) : voidEvent(inv);
        for (const l of render(e, inv, w, true)) expect(l.length).toBeLessThanOrEqual(w);
      }
    }
  });
  it('void and refund slips print the sale-time rates, not the current ones', () => {
    const inv = buildInvoice({
      ...base,
      cart: cart('cat-dine-in', [
        ['plu-adobo', 2],
        ['plu-rice', 2],
      ]),
      payments: [cashPay(100000)],
    });
    const changed = {
      ...master,
      taxSettings: { ...master.taxSettings, vatRateBp: bp(1000) },
      salesCategories: master.salesCategories.map((c) =>
        c.id === 'cat-dine-in' ? { ...c, serviceChargeBp: bp(500) } : c,
      ),
    };
    for (const e of [voidEvent(inv), refundEvent(inv)]) {
      const out = renderText(adjustmentSlipDoc(e, inv, changed, { reprint: true }), {
        width: 48,
      }).join('\n');
      expect(out).toContain('Service Charge 10%');
      expect(out).toContain('VAT Amount (12%)');
    }
  });
});
