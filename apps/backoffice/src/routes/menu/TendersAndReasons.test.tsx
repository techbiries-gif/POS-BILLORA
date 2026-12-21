import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake } from './menuTestkit';

const TENDERS = [
  {
    id: 't1',
    business_id: 'b1',
    code: 'CASH',
    name: 'Cash',
    kind: 'cash',
    opens_drawer: true,
    allows_change: true,
    requires_reference: false,
    active: true,
  },
];

function setup() {
  const fake = menuFake({ tender_types: TENDERS, void_reasons: [] });
  renderApp(<App />, fake.client, '/menu/tenders');
  return fake;
}

describe('TendersAndReasons', () => {
  it('saves a tender marked "requires reference"', async () => {
    const fake = setup();
    expect(await screen.findByRole('cell', { name: 'Cash' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Tender code'), 'GCASH');
    await userEvent.type(screen.getByLabelText('Tender name'), 'GCash');
    await userEvent.selectOptions(screen.getByLabelText('Tender kind'), 'ewallet');
    await userEvent.click(screen.getByLabelText('Requires reference'));
    await userEvent.click(screen.getByRole('button', { name: 'Save tender' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('tender_types', {
      business_id: 'b1',
      code: 'GCASH',
      name: 'GCash',
      kind: 'ewallet',
      opens_drawer: false,
      allows_change: false,
      requires_reference: true,
      active: true,
    });
  });

  it('adds a void reason', async () => {
    const fake = setup();
    await userEvent.type(await screen.findByLabelText('Reason code'), 'WRONG');
    await userEvent.type(screen.getByLabelText('Reason label'), 'Wrong order');
    await userEvent.selectOptions(screen.getByLabelText('Reason kind'), 'invoice-void');
    await userEvent.click(screen.getByRole('button', { name: 'Save reason' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('void_reasons', {
      business_id: 'b1',
      code: 'WRONG',
      label: 'Wrong order',
      kind: 'invoice-void',
      active: true,
    });
  });
});
