import { Link, NavLink, Outlet } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useCurrentBusiness } from '../../lib/business';

export function SalesLayout() {
  const { businessId } = useCurrentBusiness();
  return (
    <>
      <PageHeader title="Sales" />
      <nav aria-label="Sales" className="subnav">
        <NavLink to="/sales" end>
          By day
        </NavLink>
        <NavLink to="/sales/z">Z readings</NavLink>
      </nav>
      {businessId ? (
        <Outlet />
      ) : (
        <p>
          No businesses yet — create one in <Link to="/admin/businesses">Admin</Link>.
        </p>
      )}
    </>
  );
}
