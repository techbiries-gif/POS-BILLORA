import { add, type Centavos } from '../money/centavos.js';
import { applyBp, exclusiveOf } from '../money/rounding.js';
import { type TaxSettings } from '../settings/tax-settings.js';
import { type SalesCategory, type TaxClass } from '../catalog/types.js';

/** VAT-exclusive amount of the regular (non-SC/PWD) gross: the service charge base. */
export const serviceChargeBase = (
  regularByClass: Record<TaxClass, Centavos>,
  settings: TaxSettings,
): Centavos =>
  add(
    add(
      exclusiveOf(regularByClass.vatable, settings.vatRateBp, settings.rounding),
      regularByClass['vat-exempt'],
    ),
    regularByClass['zero-rated'],
  );

/** Service charge for the invoice (one rounding) and the VAT on it (service charge is VATable). */
export const serviceChargeFor = (args: {
  category: Pick<SalesCategory, 'serviceChargeBp'>;
  regularByClass: Record<TaxClass, Centavos>;
  settings: TaxSettings;
}): { serviceCharge: Centavos; serviceChargeVat: Centavos } => {
  const { category, regularByClass, settings } = args;
  const serviceCharge = applyBp(
    serviceChargeBase(regularByClass, settings),
    category.serviceChargeBp,
    settings.rounding,
  );
  return {
    serviceCharge,
    serviceChargeVat: applyBp(serviceCharge, settings.vatRateBp, settings.rounding),
  };
};
