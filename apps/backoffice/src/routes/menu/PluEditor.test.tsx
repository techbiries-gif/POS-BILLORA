import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake, SALES_CATEGORIES } from './menuTestkit';

const PLU = {
  id: 'p1',
  business_id: 'b1',
  code: '1001',
  name: 'Chicken Adobo',
  name_alt: null,
  department_id: null,
  tax_class: 'vatable',
  sc_pwd_eligible: true,
  open_price: false,
  active: true,
};
const PRICES = [
  { plu_id: 'p1', business_id: 'b1', level: 1, price: 25000 },
  { plu_id: 'p1', business_id: 'b1', level: 2, price: 24000 },
];

function setup() {
  const fake = menuFake({
    plus: [PLU],
    plu_prices: PRICES,
    departments: [],
    sales_categories: SALES_CATEGORIES,
  });
  renderApp(<App />, fake.client, '/menu/items/p1');
  return fake;
}

describe('PluEditor', () => {
  it('labels each level with the active categories that use it', async () => {
    setup();
    expect(await screen.findByLabelText('Level 1 · Dine In, Take Out')).toHaveValue('250.00');
    expect(screen.getByLabelText('Level 3 · Delivery')).toHaveValue('');
    expect(screen.getByLabelText('Level 2')).toHaveValue('240.00');
    expect(screen.getAllByLabelText(/^Level \d/)).toHaveLength(10);
  });

  it('saves level 3 as 15000 centavos when you type 150', async () => {
    const fake = setup();
    await userEvent.type(await screen.findByLabelText('Level 3 · Delivery'), '150');
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    // Only the new level is inserted; unchanged levels are left alone. Never an upsert: the
    // database lets the back office update price only, and PostgREST upsert sets every column.
    expect(fake.insert).toHaveBeenCalledWith('plu_prices', [
      { plu_id: 'p1', business_id: 'b1', level: 3, price: 15000 },
    ]);
    expect(fake.upsert).not.toHaveBeenCalled();
    expect(fake.update).not.toHaveBeenCalledWith('plu_prices', expect.anything());
    expect(fake.remove).not.toHaveBeenCalled();
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('updates only the price of a level that changed', async () => {
    const fake = setup();
    const l2 = await screen.findByLabelText('Level 2');
    await userEvent.clear(l2);
    await userEvent.type(l2, '230');
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(fake.update).toHaveBeenCalledWith('plu_prices', { price: 23000 }));
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it('deletes the price row when a level is cleared', async () => {
    const fake = setup();
    await userEvent.clear(await screen.findByLabelText('Level 2'));
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(fake.remove).toHaveBeenCalled());
    expect(fake.remove).toHaveBeenCalledWith('plu_prices', { plu_id: 'p1', level: 2 });
    expect(fake.remove).toHaveBeenCalledTimes(1);
  });

  it('rejects a bad price without saving', async () => {
    const fake = setup();
    const l3 = await screen.findByLabelText('Level 3 · Delivery');
    await userEvent.type(l3, '12.345');
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    expect(await screen.findByText(/Enter a price like/)).toBeInTheDocument();
    expect(fake.insert).not.toHaveBeenCalled();
    expect(fake.update).not.toHaveBeenCalled();
  });

  it('creates a new item then writes its prices against the new id', async () => {
    const fake = menuFake({ departments: [], sales_categories: [] });
    renderApp(<App />, fake.client, '/menu/items/new');
    await userEvent.type(await screen.findByLabelText('Code'), 'N-1');
    await userEvent.type(screen.getByLabelText('Name'), 'Halo-halo');
    await userEvent.type(screen.getByLabelText('Level 1'), '1,250.00');
    await userEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalledTimes(2));
    expect(fake.insert).toHaveBeenCalledWith(
      'plus',
      expect.objectContaining({ business_id: 'b1', code: 'N-1', tax_class: 'vatable' }),
    );
    expect(fake.upsert).not.toHaveBeenCalled();
    expect(fake.insert).toHaveBeenCalledWith('plu_prices', [
      { plu_id: 'new-id', business_id: 'b1', level: 1, price: 125000 },
    ]);
  });
});
