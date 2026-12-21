import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { fakeSession, fakeSupabase, renderApp } from '../test/fakeSupabase';
import { RequireAuth, RequirePlatformAdmin } from './auth';

function ui() {
  return (
    <Routes>
      <Route path="/sign-in" element={<p>Sign in page</p>} />
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>Home</p>} />
        <Route element={<RequirePlatformAdmin />}>
          <Route path="/admin" element={<p>Admin area</p>} />
        </Route>
      </Route>
    </Routes>
  );
}

const member = { isPlatformAdmin: false, memberships: [{ businessId: 'b1', role: 'owner' }] };

describe('auth guards', () => {
  it('redirects to /sign-in without a session', async () => {
    const { client } = fakeSupabase({ session: null });
    renderApp(ui(), client, '/');
    expect(await screen.findByText('Sign in page')).toBeInTheDocument();
  });

  it('lets a signed-in user through', async () => {
    const { client } = fakeSupabase({ session: fakeSession(), whoami: member });
    renderApp(ui(), client, '/');
    expect(await screen.findByText('Home')).toBeInTheDocument();
  });

  it('shows 404 on /admin for a non-admin', async () => {
    const { client } = fakeSupabase({ session: fakeSession(), whoami: member });
    renderApp(ui(), client, '/admin');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });

  it('lets a platform admin into /admin', async () => {
    const { client } = fakeSupabase({
      session: fakeSession(),
      whoami: { isPlatformAdmin: true, memberships: [] },
    });
    renderApp(ui(), client, '/admin');
    expect(await screen.findByText('Admin area')).toBeInTheDocument();
  });
});
