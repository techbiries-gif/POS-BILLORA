import { NavLink, Outlet } from 'react-router-dom';
import { SignOutButton } from '../components/SignOutButton';
import { useWhoami } from '../lib/auth';
import { BusinessProvider, businessLabel, useCurrentBusiness } from '../lib/business';
import { NoBusiness } from './NoBusiness';

const NAV = [
  { to: '/business', label: 'Business' },
  { to: '/stores', label: 'Stores & tills' },
  { to: '/menu', label: 'Menu & prices' },
  { to: '/staff', label: 'Staff & PINs' },
  { to: '/sales', label: 'Daily sales' },
];

export function AppShell() {
  const whoami = useWhoami();
  if (whoami.isPending) return <p role="status">Loading…</p>;
  if (whoami.isError) {
    return (
      <main className="page-center">
        <p className="form-error" role="alert">
          Could not load your account: {whoami.error.message}
        </p>
      </main>
    );
  }
  return (
    <BusinessProvider>
      <Shell
        isPlatformAdmin={whoami.data.isPlatformAdmin}
        hasMembership={whoami.data.memberships.length > 0}
      />
    </BusinessProvider>
  );
}

function Shell({
  isPlatformAdmin,
  hasMembership,
}: {
  isPlatformAdmin: boolean;
  hasMembership: boolean;
}) {
  const { businessId, setBusinessId, businesses, isLoading } = useCurrentBusiness();
  if (isLoading) return <p role="status">Loading…</p>;
  if (!isPlatformAdmin && (!hasMembership || businesses.length === 0)) return <NoBusiness />;

  const items = isPlatformAdmin ? [...NAV, { to: '/admin/businesses', label: 'Admin' }] : NAV;
  return (
    <div className="shell">
      <aside className="shell-side">
        <p className="shell-brand">pos-base</p>
        <nav aria-label="Main">
          <ul>
            {items.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to}>{item.label}</NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <div className="shell-body">
        <header className="shell-top">
          {businesses.length > 1 ? (
            <div className="business-picker">
              <label htmlFor="business-picker">Business</label>
              <select
                id="business-picker"
                value={businessId ?? ''}
                onChange={(e) => setBusinessId(e.target.value)}
              >
                {businesses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {businessLabel(b)}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="business-name">{businesses[0] ? businessLabel(businesses[0]) : ''}</p>
          )}
          <SignOutButton />
        </header>
        <main className="shell-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
