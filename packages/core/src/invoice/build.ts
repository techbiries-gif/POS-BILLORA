import { CoreError } from '../errors.js';
import { add, mulQty, sub, type BasisPoints, type Centavos } from '../money/centavos.js';
import { type Cart, type MasterDataSnapshot, type SalesCategory } from '../catalog/types.js';
import { resolveLinePrice } from '../catalog/pricing.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import { applyScPwd } from '../tax/sc-pwd.js';
import { serviceChargeFor } from '../tax/service-charge.js';
import { formatDocumentNo } from './serial.js';
import { settlePayments } from './payments.js';
import {
  type Invoice,
  type InvoiceLine,
  type InvoiceTotals,
  type Payment,
  type ScPwdDetails,
} from './types.js';

type ScPwdAmounts = { share: Centavos; base: Centavos; discount: Centavos };

const quoteLines = (
  lines: readonly InvoiceLine[],
  scPwd: ScPwdDetails | undefined,
  category: Pick<SalesCategory, 'serviceChargeBp'>,
  settings: TaxSettings,
): { totals: InvoiceTotals; scPwd?: ScPwdAmounts } => {
  const r = applyScPwd(lines, scPwd, settings);
  const sc = serviceChargeFor({ category, regularByClass: r.totals.regularByClass, settings });
  const { scPwdShareByClass: _share, regularByClass: _regular, ...t } = r.totals;
  void _share;
  void _regular;
  const totalDue = add(
    add(
      sub(sub(sub(t.grossSales, t.scPwdVatRemoved), t.scDiscount), t.pwdDiscount),
      sc.serviceCharge,
    ),
    sc.serviceChargeVat,
  );
  return {
    totals: { ...t, ...sc, totalDue },
    ...(r.scPwd !== undefined ? { scPwd: r.scPwd } : {}),
  };
};

/** The one totals pipeline shared by quoteCart/buildInvoice and refunds. */
export const totalsForLines = (
  lines: readonly InvoiceLine[],
  scPwd: ScPwdDetails | undefined,
  category: Pick<SalesCategory, 'serviceChargeBp'>,
  settings: TaxSettings,
): InvoiceTotals => quoteLines(lines, scPwd, category, settings).totals;

const quote = (
  cart: Cart,
  master: MasterDataSnapshot,
  scPwd?: ScPwdDetails,
): { lines: InvoiceLine[]; totals: InvoiceTotals; scPwd?: ScPwdAmounts } => {
  const category = master.salesCategories.find((c) => c.id === cart.salesCategoryId);
  if (category === undefined || !category.active) {
    throw new CoreError('INVALID_MASTER_DATA', `Unknown sales category ${cart.salesCategoryId}`);
  }
  const lines: InvoiceLine[] = [];
  for (const cl of cart.lines) {
    if (cl.voided === true) continue;
    const plu = master.plus.find((p) => p.id === cl.pluId);
    if (plu === undefined) throw new CoreError('UNKNOWN_PLU', `Unknown PLU ${cl.pluId}`);
    if (!Number.isSafeInteger(cl.qty) || cl.qty < 1) {
      throw new CoreError(
        'INVALID_MONEY',
        `Quantity must be an integer of at least 1: ${String(cl.qty)}`,
      );
    }
    const { unitPrice, taxClass } = resolveLinePrice(cl, plu, category);
    lines.push({
      lineId: cl.lineId,
      pluId: plu.id,
      pluCode: plu.code,
      name: plu.name,
      qty: cl.qty,
      unitPrice,
      gross: mulQty(unitPrice, cl.qty),
      taxClass,
      scPwdEligible: plu.scPwdEligible,
    });
  }
  const q = quoteLines(lines, scPwd, category, master.taxSettings);
  return { lines, ...q };
};

export const quoteCart = (
  cart: Cart,
  master: MasterDataSnapshot,
  scPwd?: ScPwdDetails,
): { lines: InvoiceLine[]; totals: InvoiceTotals } => {
  const { lines, totals } = quote(cart, master, scPwd);
  return { lines, totals };
};

export const buildInvoice = (args: {
  cart: Cart;
  master: MasterDataSnapshot;
  scPwd?: ScPwdDetails;
  payments: Payment[];
  id: string;
  serialNo: number;
  businessDate: string;
  issuedAt: string;
  cashierId: string;
  buyer?: Invoice['buyer'];
  training: boolean;
}): Invoice => {
  const { cart, master, payments } = args;
  const q = quote(cart, master, args.scPwd);
  for (const p of payments) {
    const tender = master.tenderTypes.find((t) => t.id === p.tenderTypeId);
    if (tender === undefined) {
      throw new CoreError('INVALID_MASTER_DATA', `Unknown tender ${p.tenderTypeId}`);
    }
    if (tender.requiresReference && (p.reference === undefined || p.reference.trim() === '')) {
      throw new CoreError('REFERENCE_REQUIRED', `${tender.name} needs a reference`);
    }
  }
  const { paid, remaining, change } = settlePayments(
    q.totals.totalDue,
    payments,
    master.tenderTypes,
  );
  if (remaining > 0) {
    throw new CoreError('PAYMENT_SHORT', `Payment is short by ${String(remaining)} centavos`);
  }
  if (sub(paid, q.totals.totalDue) !== change) {
    throw new CoreError('OVERPAY_NON_CASH', 'Overpayment exceeds what cash tenders can return');
  }
  const category = master.salesCategories.find((c) => c.id === cart.salesCategoryId);
  return {
    id: args.id,
    tillId: master.till.id,
    storeId: master.store.id,
    businessId: master.business.id,
    serialNo: args.serialNo,
    documentNo: formatDocumentNo(
      args.training ? 'training' : 'invoice',
      args.serialNo,
      master.till.invoiceSerialWidth,
    ),
    businessDate: args.businessDate,
    issuedAt: args.issuedAt,
    cashierId: args.cashierId,
    salesCategoryId: cart.salesCategoryId,
    salesCategoryName: category?.name ?? '',
    diners: cart.diners,
    lines: q.lines,
    ...(args.scPwd !== undefined && q.scPwd !== undefined
      ? { scPwd: { ...args.scPwd, ...q.scPwd } }
      : {}),
    totals: q.totals,
    pricingBasis: {
      serviceChargeBp: category?.serviceChargeBp ?? (0 as BasisPoints),
      tax: { ...master.taxSettings },
    },
    payments,
    change,
    ...(args.buyer !== undefined ? { buyer: args.buyer } : {}),
    training: args.training,
  };
};
