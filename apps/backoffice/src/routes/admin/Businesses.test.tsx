import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from './adminTestkit';

const biz = (id: string, name: string) => ({
  id,
  registered_name: name,
  trade_name: null,
  tin: '123456789',
  vat_registered: true,
  created_at: '2026-12-01T00:00:00Z',
});

describe('admin access', () => {
  it('shows 404 to a non-admin for /admin/*', async () => {
    const fake = adminFake(
      { businesses: [biz('b1', 'Alpha Foods Inc')] },
      { isPlatformAdmin: false },
    );
    renderApp(<App />, fake.client, '/admin/businesses');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
    expect(fake.from).not.toHaveBeenCalledWith('memberships');
  });
});

describe('Businesses', () => {
  it('lists businesses with owner status, store count and hub status', async () => {
    const fake = adminFake({
      businesses: [biz('b1', 'Alpha Foods Inc'), biz('b2', 'Beta Dining Corp')],
      memberships: [{ business_id: 'b1', user_id: 'u1', role: 'owner' }],
      stores: [
        { id: 's1', business_id: 'b1', name: 'Main', active: true },
        { id: 's2', business_id: 'b1', name: 'Branch', active: true },
      ],
      hubs: [
        { store_id: 's1', business_id: 'b1', last_seen_at: null, auth_user_id: 'h1' },
        { store_id: 's2', business_id: 'b1', last_seen_at: null, auth_user_id: null },
      ],
    });
    renderApp(<App />, fake.client, '/admin/businesses');
    const alpha = (await screen.findByRole('cell', { name: 'Alpha Foods Inc' })).closest('tr')!;
    expect(within(alpha).getByText('Owner invited')).toBeInTheDocument();
    expect(within(alpha).getByText('1 of 2 stores have a hub')).toBeInTheDocument();
    const beta = screen.getByRole('cell', { name: 'Beta Dining Corp' }).closest('tr')!;
    expect(within(beta).getByText('No owner yet')).toBeInTheDocument();
    expect(within(beta).getByRole('link', { name: /Invite owner/ })).toHaveAttribute(
      'href',
      '/admin/businesses/b2/invite',
    );
    expect(screen.getByRole('link', { name: 'Create business' })).toHaveAttribute(
      'href',
      '/admin/businesses/new',
    );
  });

  it('shows a dash for hub status when the hubs table is unavailable', async () => {
    const fake = adminFake(
      { businesses: [biz('b1', 'Alpha Foods Inc')], stores: [] },
      { errors: { hubs: 'relation "hubs" does not exist' } },
    );
    renderApp(<App />, fake.client, '/admin/businesses');
    const row = (await screen.findByRole('cell', { name: 'Alpha Foods Inc' })).closest('tr')!;
    expect(within(row).getByText('—')).toBeInTheDocument();
  });
});
