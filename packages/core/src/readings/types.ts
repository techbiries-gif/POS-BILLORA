// Reading types only. Task 15 adds the computation (computeXReading, computeZReading, ...).
import { type Centavos } from '../money/centavos.js';
import { type BusinessDate, type IsoTimestamp, type TillId } from '../catalog/types.js';

export interface ReadingTotals {
  grossSales: Centavos;
  scPwdVatRemoved: Centavos;
  scDiscount: Centavos;
  pwdDiscount: Centavos;
  voidAmount: Centavos;
  refundAmount: Centavos;
  serviceCharge: Centavos;
  serviceChargeVat: Centavos;
  netSales: Centavos;
  vatableSales: Centavos;
  vatAmount: Centavos;
  vatExemptSales: Centavos;
  zeroRatedSales: Centavos;
  byTender: Array<{ tenderTypeId: string; name: string; count: number; amount: Centavos }>;
  bySalesCategory: Array<{
    salesCategoryId: string;
    name: string;
    count: number;
    amount: Centavos;
  }>;
  counts: {
    invoices: number;
    voidedInvoices: number;
    lineVoids: number;
    refunds: number;
    reprints: number;
    drawerOpens: number;
    diners: number;
    scTxns: number;
    pwdTxns: number;
    trainingEvents: number;
  };
  firstInvoice?: string;
  lastInvoice?: string;
  firstVoidSlip?: string;
  lastVoidSlip?: string;
  firstRefundSlip?: string;
  lastRefundSlip?: string;
}

export interface XReading {
  readingNo: number;
  tillId: TillId;
  shiftId?: string;
  from: IsoTimestamp;
  to: IsoTimestamp;
  businessDate: BusinessDate;
  totals: ReadingTotals;
}

export interface ZReading extends Omit<XReading, 'shiftId' | 'readingNo'> {
  zCounter: number;
  gtResetCounter: number;
  oldGrandTotal: Centavos;
  newGrandTotal: Centavos;
}
