import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake } from './menuTestkit';

describe('Departments', () => {
  it('adds a department', async () => {
    const fake = menuFake({
      departments: [{ id: 'd1', business_id: 'b1', code: 'FOOD', name: 'Food' }],
    });
    renderApp(<App />, fake.client, '/menu/departments');
    expect(await screen.findByText('Food')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Code'), 'DRINK');
    await userEvent.type(screen.getByLabelText('Name'), 'Drinks');
    await userEvent.click(screen.getByRole('button', { name: 'Save department' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('departments', {
      business_id: 'b1',
      code: 'DRINK',
      name: 'Drinks',
    });
  });
});
