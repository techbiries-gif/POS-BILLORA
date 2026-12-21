import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { fakeSession, fakeSupabase, renderApp } from '../test/fakeSupabase';
import { AcceptInvite } from './AcceptInvite';

function ui() {
  return (
    <Routes>
      <Route path="/accept-invite" element={<AcceptInvite />} />
      <Route path="/" element={<p>Back office home</p>} />
    </Routes>
  );
}

describe('AcceptInvite', () => {
  it('blocks mismatched passwords', async () => {
    const { client, auth } = fakeSupabase({ session: fakeSession() });
    renderApp(ui(), client, '/accept-invite');
    await userEvent.type(await screen.findByLabelText('New password'), 'long-enough-1');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'long-enough-2');
    await userEvent.click(screen.getByRole('button', { name: 'Set password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match');
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('calls updateUser on match and routes to /', async () => {
    const { client, auth } = fakeSupabase({ session: fakeSession() });
    renderApp(ui(), client, '/accept-invite');
    await userEvent.type(await screen.findByLabelText('New password'), 'long-enough-1');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'long-enough-1');
    await userEvent.click(screen.getByRole('button', { name: 'Set password' }));
    expect(await screen.findByText('Back office home')).toBeInTheDocument();
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'long-enough-1' });
  });

  it('shows an inline error when updateUser fails', async () => {
    const { client } = fakeSupabase({
      session: fakeSession(),
      updateUserError: { message: 'Password is too weak' },
    });
    renderApp(ui(), client, '/accept-invite');
    await userEvent.type(await screen.findByLabelText('New password'), 'long-enough-1');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'long-enough-1');
    await userEvent.click(screen.getByRole('button', { name: 'Set password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Password is too weak');
  });

  it('explains when there is no invite session', async () => {
    const { client } = fakeSupabase({ session: null });
    renderApp(ui(), client, '/accept-invite');
    expect(await screen.findByRole('alert')).toHaveTextContent(/invite link/i);
  });
});
