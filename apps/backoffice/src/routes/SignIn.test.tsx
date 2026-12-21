import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { fakeSupabase, renderApp } from '../test/fakeSupabase';
import { SignIn } from './SignIn';

function ui() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/" element={<p>Back office home</p>} />
    </Routes>
  );
}

describe('SignIn', () => {
  it('shows a friendly message for a wrong password', async () => {
    const { client } = fakeSupabase({ signInError: { message: 'Invalid login credentials' } });
    renderApp(ui(), client, '/sign-in');
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
  });

  it('navigates to / on success', async () => {
    const { client, auth } = fakeSupabase();
    renderApp(ui(), client, '/sign-in');
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Back office home')).toBeInTheDocument();
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: 'a@b.co',
      password: 'secret-pass',
    });
  });

  it('has no sign-up link', () => {
    const { client } = fakeSupabase();
    renderApp(ui(), client, '/sign-in');
    expect(screen.queryByText(/sign.?up|create account|register/i)).not.toBeInTheDocument();
  });

  it('sends a reset email from Forgot password', async () => {
    const { client, auth } = fakeSupabase();
    renderApp(ui(), client, '/sign-in');
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    await waitFor(() =>
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('a@b.co', {
        redirectTo: `${window.location.origin}/accept-invite`,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(/reset link/i);
  });
});
