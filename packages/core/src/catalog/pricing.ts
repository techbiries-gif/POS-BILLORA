import { CoreError } from '../errors.js';
import { type Centavos } from '../money/centavos.js';
import { type CartLine, type Plu, type SalesCategory, type TaxClass } from './types.js';

/** Unit price (VAT-inclusive) and tax class for one cart line in a sales category. */
export const resolveLinePrice = (
  line: CartLine,
  plu: Plu,
  category: SalesCategory,
): { unitPrice: Centavos; taxClass: TaxClass } => {
  if (!plu.active) throw new CoreError('UNKNOWN_PLU', `PLU ${plu.code} is not active`);
  const taxClass = category.taxClassOverride ?? plu.taxClass;
  if (plu.openPrice) {
    const p = line.openPrice;
    if (p === undefined || !Number.isSafeInteger(p) || p < 0) {
      throw new CoreError('OPEN_PRICE_REQUIRED', `PLU ${plu.code} needs an open price`);
    }
    return { unitPrice: p, taxClass };
  }
  const price = plu.prices[category.priceLevel - 1];
  if (price === null || price === undefined) {
    throw new CoreError('NO_PRICE', `PLU ${plu.code} has no price at level ${category.priceLevel}`);
  }
  return { unitPrice: price, taxClass };
};
