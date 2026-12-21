import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeSession, fakeSupabase, renderApp } from '../../test/fakeSupabase';
import { withTables } from '../../test/fakeTables';
import { TaxSettings } from './TaxSettings';

function setup() {
  const fake = fakeSupabase({ session: fakeSession() });
  const tables = withTables(fake.client, {
    tax_settings: [
      {
        business_id: 'b1',
        vat_rate_bp: 1200,
        sc_discount_bp: 2000,
        pwd_discount_bp: 2000,
        rounding: 'truncate',
      },
    ],
  });
  renderApp(<TaxSettings businessId="b1" />, fake.client);
  return tables;
}

describe('TaxSettings', () => {
  it('shows percentages, truncate default and the helper text, with no service-charge field', async () => {
    setup();
    expect(await screen.findByLabelText('VAT %')).toHaveValue('12');
    expect(screen.getByLabelText('Senior citizen discount %')).toHaveValue('20');
    expect(screen.getByLabelText('Rounding')).toHaveValue('truncate');
    expect(
      screen.getByText(
        "Matches the BIR consultant's handwritten example; confirm before going live",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/service/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^SC/)).not.toBeInTheDocument();
  });

  it('saves integer basis points', async () => {
    const { update } = setup();
    const vat = await screen.findByLabelText('VAT %');
    await userEvent.clear(vat);
    await userEvent.type(vat, '12.5');
    await userEvent.selectOptions(screen.getByLabelText('Rounding'), 'half-up');
    await userEvent.click(screen.getByRole('button', { name: 'Save tax settings' }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith('tax_settings', {
        vat_rate_bp: 1250,
        sc_discount_bp: 2000,
        pwd_discount_bp: 2000,
        rounding: 'half-up',
      }),
    );
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('rejects out-of-range percentages', async () => {
    const { update } = setup();
    const vat = await screen.findByLabelText('VAT %');
    await userEvent.clear(vat);
    await userEvent.type(vat, '101');
    await userEvent.click(screen.getByRole('button', { name: 'Save tax settings' }));
    expect(await screen.findByText(/0 to 100/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });
});
