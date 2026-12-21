import { type BasisPoints, type Centavos } from '../money/centavos.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import {
  type BusinessDate,
  type BusinessId,
  type InvoiceId,
  type IsoTimestamp,
  type StoreId,
  type TaxClass,
  type TenderKind,
  type TillId,
  type UserId,
} from '../catalog/types.js';

export interface InvoiceLine {
  lineId: string;
  pluId: string;
  pluCode: string;
  name: string;
  qty: number;
  unitPrice: Centavos;
  gross: Centavos; // qty × unitPrice, VAT-inclusive
  taxClass: TaxClass;
  scPwdEligible: boolean;
}

export interface InvoiceTotals {
  grossSales: Centavos;
  scPwdVatRemoved: Centavos;
  scDiscount: Centavos;
  pwdDiscount: Centavos;
  serviceCharge: Centavos;
  serviceChargeVat: Centavos;
  vatableSales: Centavos;
  vatAmount: Centavos;
  vatExemptSales: Centavos;
  zeroRatedSales: Centavos;
  totalDue: Centavos;
}

export interface ScPwdHolder {
  kind: 'SC' | 'PWD';
  idNo: string;
  name: string;
  tin?: string;
}

export interface ScPwdDetails {
  holders: ScPwdHolder[]; // whole-bill: exactly 1; per-head: 1..diners (SC and PWD may mix)
  coverage: { mode: 'whole-bill' } | { mode: 'per-head'; diners: number };
}

export interface Payment {
  tenderTypeId: string;
  kind: TenderKind;
  amount: Centavos;
  reference?: string;
}

/**
 * The rates and settings this sale was priced with, frozen at sale time. A refund recomputes from
 * it and a reprint prints its rate labels (service charge %, VAT %, SC/PWD %) from it, so neither
 * reads current master data or settings (the owner may change a rate, or delete the sales category,
 * after the sale). The category's VAT class is already frozen per line (`InvoiceLine.taxClass`).
 * Its contents are never printed as a block; only the rate labels derive from it.
 */
export interface PricingBasis {
  serviceChargeBp: BasisPoints; // the category's service-charge rate when the sale was made
  tax: TaxSettings; // VAT rate, SC/PWD discount rates and rounding mode in force for the sale
}

export interface Invoice {
  id: InvoiceId;
  tillId: TillId;
  storeId: StoreId;
  businessId: BusinessId;
  serialNo: number; // invoice series, or training series when training
  documentNo: string; // formatDocumentNo(): '0000000123' or 'T-000012'
  businessDate: BusinessDate;
  issuedAt: IsoTimestamp;
  cashierId: UserId;
  salesCategoryId: string;
  salesCategoryName: string;
  diners: number;
  lines: InvoiceLine[];
  scPwd?: ScPwdDetails & { share: Centavos; base: Centavos; discount: Centavos };
  totals: InvoiceTotals;
  pricingBasis: PricingBasis;
  payments: Payment[];
  change: Centavos;
  buyer?: { name?: string; tin?: string; address?: string };
  training: boolean;
}
