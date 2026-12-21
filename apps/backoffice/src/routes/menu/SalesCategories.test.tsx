import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake, SALES_CATEGORIES } from './menuTestkit';

function setup() {
  const fake = menuFake({ sales_categories: SALES_CATEGORIES });
  renderApp(<App />, fake.client, '/menu/categories');
  return fake;
}

async function fillNew(service: string) {
  await userEvent.type(await screen.findByLabelText('Name'), 'Bar');
  await userEvent.selectOptions(screen.getByLabelText('Price level'), '4');
  const sc = screen.getByLabelText('Service charge %');
  await userEvent.clear(sc);
  await userEvent.type(sc, service);
  await userEvent.click(screen.getByRole('button', { name: 'Save category' }));
}

describe('SalesCategories', () => {
  it('shows the helper text and the existing categories', async () => {
    setup();
    expect(
      await screen.findByText(
        'Charged on the VAT-exclusive amount; never on the senior citizen/PWD share',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText('Delivery')).toBeInTheDocument();
  });

  it('saves a 10 % service charge as 1000 basis points', async () => {
    const fake = setup();
    await fillNew('10');
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith(
      'sales_categories',
      expect.objectContaining({
        business_id: 'b1',
        name: 'Bar',
        price_level: 4,
        service_charge_bp: 1000,
        tax_class_override: null,
      }),
    );
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('rejects 25 % (maximum is 20 %)', async () => {
    const fake = setup();
    await fillNew('25');
    expect(await screen.findByText("Service charge can't be more than 20 %")).toBeInTheDocument();
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it('edits an existing category with update', async () => {
    const fake = setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Delivery' }));
    const sc = screen.getByLabelText('Service charge %');
    await userEvent.clear(sc);
    await userEvent.type(sc, '12.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save category' }));
    await waitFor(() => expect(fake.update).toHaveBeenCalled());
    expect(fake.update).toHaveBeenCalledWith(
      'sales_categories',
      expect.objectContaining({ name: 'Delivery', service_charge_bp: 1250 }),
    );
  });
});
