import { type MasterDataSnapshot } from '../catalog/types.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import { type BasisPoints } from '../money/centavos.js';
import { type Invoice, type PricingBasis } from '../invoice/types.js';

export interface PrintedRates {
  serviceChargeBp: BasisPoints | undefined;
  tax: TaxSettings;
}

/**
 * The rates a document prints for an invoice: the sale's own `pricingBasis` (so a reprint after the
 * owner changes a rate still matches the printed amounts). Only an invoice with no snapshot (an old
 * or frozen test vector) falls back to the current master data.
 */
export const printedRates = (inv: Invoice, master: MasterDataSnapshot): PrintedRates => {
  const basis = inv.pricingBasis as PricingBasis | undefined;
  if (basis !== undefined) return { serviceChargeBp: basis.serviceChargeBp, tax: basis.tax };
  const category = master.salesCategories.find((c) => c.id === inv.salesCategoryId);
  return { serviceChargeBp: category?.serviceChargeBp, tax: master.taxSettings };
};
