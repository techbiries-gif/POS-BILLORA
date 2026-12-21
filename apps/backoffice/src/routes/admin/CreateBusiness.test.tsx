import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from './adminTestkit';

function setup(rpcError?: string) {
  const fake = adminFake(
    {},
    {
      rpc: (fn) =>
        fn === 'create_business'
          ? rpcError
            ? { data: null, error: { message: rpcError } }
            : { data: 'new-id', error: null }
          : { data: null, error: null },
    },
  );
  renderApp(<App />, fake.client, '/admin/businesses/new');
  return fake;
}

async function fillValid() {
  await userEvent.type(await screen.findByLabelText('Registered name'), 'Gamma Grill Inc');
  await userEvent.type(screen.getByLabelText('TIN'), '123-456-789');
  await userEvent.type(screen.getByLabelText('Registered address'), '5 Rizal Ave');
}

describe('CreateBusiness', () => {
  it('calls create_business with a 9-digit tin and goes to the invite page', async () => {
    const fake = setup();
    await fillValid();
    await userEvent.click(screen.getByLabelText('VAT registered'));
    await userEvent.click(screen.getByRole('button', { name: 'Create business' }));
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('create_business', {
        p: {
          registeredName: 'Gamma Grill Inc',
          tradeName: null,
          tin: '123456789',
          headOfficeBranchCode: '00000',
          registeredAddress: '5 Rizal Ave',
          vatRegistered: true,
        },
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Invite owner' })).toBeInTheDocument();
  });

  it('shows inline errors and does not call the rpc for an invalid TIN', async () => {
    const fake = setup();
    await userEvent.type(await screen.findByLabelText('Registered name'), 'X');
    await userEvent.type(screen.getByLabelText('TIN'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'Create business' }));
    expect(await screen.findByText(/TIN must be 9 digits/)).toBeInTheDocument();
    expect(screen.getByText('Registered address is required')).toBeInTheDocument();
    expect(fake.rpc).not.toHaveBeenCalledWith('create_business', expect.anything());
  });

  it('maps not_platform_admin to a friendly message', async () => {
    setup('not_platform_admin');
    await fillValid();
    await userEvent.click(screen.getByRole('button', { name: 'Create business' }));
    expect(await screen.findByText('Only the pos-base team can do this.')).toBeInTheDocument();
  });
});
