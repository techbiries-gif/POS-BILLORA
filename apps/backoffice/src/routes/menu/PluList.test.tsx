import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake } from './menuTestkit';

const plu = (id: string, code: string, name: string, active = true) => ({
  id,
  business_id: 'b1',
  code,
  name,
  department_id: null,
  tax_class: 'vatable',
  active,
});

describe('PluList', () => {
  it('lists items with level 1 prices, filters by search and links to the editor', async () => {
    const fake = menuFake({
      plus: [plu('p1', '1001', 'Chicken Adobo'), plu('p2', '1002', 'Sinigang', false)],
      plu_prices: [{ plu_id: 'p1', business_id: 'b1', level: 1, price: 125000 }],
      departments: [],
    });
    renderApp(<App />, fake.client, '/menu');
    expect(await screen.findByText('Chicken Adobo')).toBeInTheDocument();
    expect(screen.getByText('1,250.00')).toBeInTheDocument();
    expect(screen.getByText('One menu and price list for all your stores')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New item' })).toHaveAttribute(
      'href',
      '/menu/items/new',
    );
    await userEvent.type(screen.getByLabelText('Search items'), 'sinig');
    expect(screen.queryByText('Chicken Adobo')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sinigang' })).toHaveAttribute(
      'href',
      '/menu/items/p2',
    );
  });
});
