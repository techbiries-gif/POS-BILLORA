import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { BusinessProvider } from '../../lib/business';
import { fakeSession, fakeSupabase, renderApp } from '../../test/fakeSupabase';
import { withTables } from '../../test/fakeTables';
import { BusinessSetup } from './BusinessSetup';

const row = {
  id: 'b1',
  registered_name: 'Alpha Foods Inc',
  trade_name: 'Alpha',
  tin: '111222333',
  head_office_branch_code: '000',
  registered_address: '1 Main St',
  vat_registered: false,
};

function setup() {
  const fake = fakeSupabase({
    session: fakeSession(),
    whoami: { isPlatformAdmin: false, memberships: [{ businessId: 'b1', role: 'owner' }] },
  });
  const tables = withTables(fake.client, { businesses: [row] });
  renderApp(
    <BusinessProvider>
      <BusinessSetup businessId="b1" />
    </BusinessProvider>,
    fake.client,
  );
  return tables;
}

describe('BusinessSetup', () => {
  it('saves the TIN as nine digits and shows a Saved toast', async () => {
    const { update } = setup();
    const tin = await screen.findByLabelText('TIN');
    expect(tin).toHaveValue('111-222-333');
    await userEvent.clear(tin);
    await userEvent.type(tin, '123-456-789');
    await userEvent.click(screen.getByRole('button', { name: 'Save business' }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(
      'businesses',
      expect.objectContaining({ tin: '123456789', vat_registered: false, trade_name: 'Alpha' }),
    );
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('shows inline errors and does not save an invalid TIN', async () => {
    const { update } = setup();
    const tin = await screen.findByLabelText('TIN');
    await userEvent.clear(tin);
    await userEvent.type(tin, '12345678');
    await userEvent.click(screen.getByRole('button', { name: 'Save business' }));
    expect(await screen.findByText(/TIN must be 9 digits/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it('asks for confirmation before changing VAT registration', async () => {
    const { update } = setup();
    await userEvent.click(await screen.findByLabelText('VAT registered'));
    await userEvent.click(screen.getByRole('button', { name: 'Save business' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent('Receipts will change:');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(update).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Save business' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, change it' }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        'businesses',
        expect.objectContaining({ vat_registered: true }),
      ),
    );
  });
});
