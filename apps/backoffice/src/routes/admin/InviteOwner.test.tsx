import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from './adminTestkit';

const rows = {
  businesses: [{ id: 'b1', registered_name: 'Alpha Foods Inc', trade_name: null }],
};

async function send(fake: ReturnType<typeof adminFake>, email: string) {
  renderApp(<App />, fake.client, '/admin/businesses/b1/invite');
  await userEvent.type(await screen.findByLabelText('Owner email'), email);
  await userEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
}

describe('InviteOwner', () => {
  it('invokes invite-owner and shows "Invitation sent to …"', async () => {
    const fake = adminFake(rows);
    await send(fake, 'owner@alpha.ph');
    await waitFor(() =>
      expect(fake.invoke).toHaveBeenCalledWith('invite-owner', {
        body: { businessId: 'b1', email: 'owner@alpha.ph' },
      }),
    );
    expect(await screen.findByText('Invitation sent to owner@alpha.ph')).toBeInTheDocument();
  });

  it('treats already_registered as success', async () => {
    const fake = adminFake(rows, {
      invoke: () => ({ data: { status: 'already_registered' }, error: null }),
    });
    await send(fake, 'owner@alpha.ph');
    expect(
      await screen.findByText(/Invitation sent to owner@alpha\.ph \(they already have an account/),
    ).toBeInTheDocument();
  });

  it('rejects an invalid email inline', async () => {
    const fake = adminFake(rows);
    await send(fake, 'nope');
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it('shows the error when the function fails', async () => {
    const fake = adminFake(rows, { invoke: () => ({ data: null, error: { message: 'boom' } }) });
    await send(fake, 'owner@alpha.ph');
    expect(await screen.findByText('boom')).toBeInTheDocument();
  });
});
