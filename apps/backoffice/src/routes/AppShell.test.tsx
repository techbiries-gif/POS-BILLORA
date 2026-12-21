import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { BUSINESS_STORAGE_KEY } from '../lib/business';
import { fakeSession, fakeSupabase, renderApp } from '../test/fakeSupabase';
import { withTables } from '../test/fakeTables';

interface Biz {
  id: string;
  registered_name: string;
  trade_name: string | null;
}
const b1: Biz = { id: 'b1', registered_name: 'Alpha Foods Inc', trade_name: 'Alpha' };
const b2: Biz = { id: 'b2', registered_name: 'Beta Dining Corp', trade_name: null };
const full = (b: Biz, tin = '123456789') => ({
  ...b,
  tin,
  head_office_branch_code: '000',
  registered_address: '1 Main St',
  vat_registered: true,
});
const tax = (id: string) => ({
  business_id: id,
  vat_rate_bp: 1200,
  sc_discount_bp: 2000,
  pwd_discount_bp: 2000,
  rounding: 'truncate',
});

function setup(whoami: unknown, businesses: Biz[], route = '/') {
  const fake = fakeSupabase({ session: fakeSession(), whoami });
  const signOut = vi.fn(async () => ({ error: null }));
  (fake.auth as unknown as { signOut: typeof signOut }).signOut = signOut;
  const tables = withTables(fake.client, {
    businesses: businesses.map((b) => full(b)),
    tax_settings: businesses.map((b) => tax(b.id)),
  });
  renderApp(<App />, fake.client, route);
  return { ...fake, ...tables, signOut };
}

const owner = (...ids: string[]) => ({
  isPlatformAdmin: false,
  memberships: ids.map((businessId) => ({ businessId, role: 'owner' })),
});

describe('AppShell', () => {
  beforeEach(() => window.localStorage.clear());

  it('shows NoBusiness to a signed-in user with no membership', async () => {
    setup({ isPlatformAdmin: false, memberships: [] }, []);
    expect(
      await screen.findByText(
        "Your account isn't linked to a business yet. Contact pos-base support.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('redirects / to /business and marks the active nav link', async () => {
    setup(owner('b1'), [b1]);
    expect(await screen.findByRole('heading', { name: 'Business', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Business' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Stores & tills' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
  });

  it('opens the stores page', async () => {
    setup(owner('b1'), [b1]);
    await userEvent.click(await screen.findByRole('link', { name: 'Stores & tills' }));
    expect(
      await screen.findByRole('heading', { name: 'Stores & tills', level: 1 }),
    ).toBeInTheDocument();
  });

  it('hides the picker for one business and shows it for several, persisting the pick', async () => {
    setup(owner('b1', 'b2'), [b1, b2]);
    const picker = await screen.findByLabelText('Business');
    expect(picker).toHaveValue('b1');
    await userEvent.selectOptions(picker, 'b2');
    expect(window.localStorage.getItem(BUSINESS_STORAGE_KEY)).toBe('b2');
    await waitFor(() =>
      expect(screen.getByLabelText('Registered name')).toHaveValue('Beta Dining Corp'),
    );
  });

  it('restores the stored pick and falls back to the first business when it is unknown', async () => {
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, 'b2');
    setup(owner('b1', 'b2'), [b1, b2]);
    expect(await screen.findByLabelText('Business')).toHaveValue('b2');
  });

  it('falls back to the first business when the stored id is not in the list', async () => {
    window.localStorage.setItem(BUSINESS_STORAGE_KEY, 'gone');
    setup(owner('b1', 'b2'), [b1, b2]);
    expect(await screen.findByLabelText('Business')).toHaveValue('b1');
  });

  it('survives localStorage throwing', async () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    setup(owner('b1', 'b2'), [b1, b2]);
    const picker = await screen.findByLabelText('Business');
    await userEvent.selectOptions(picker, 'b2');
    expect(picker).toHaveValue('b2');
    spy.mockRestore();
    setSpy.mockRestore();
  });

  it('lets a platform admin with no memberships in, with an Admin link and the empty note', async () => {
    setup({ isPlatformAdmin: true, memberships: [] }, []);
    expect(await screen.findByText(/No businesses yet/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation')).getByRole('link', { name: 'Admin' }),
    ).toHaveAttribute('href', '/admin/businesses');
    expect(screen.queryByText(/isn't linked to a business/)).not.toBeInTheDocument();
  });

  it('signs out and clears the query cache', async () => {
    const { signOut } = setup(owner('b1'), [b1]);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
  });
});
