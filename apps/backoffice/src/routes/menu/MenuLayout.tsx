import { Link, NavLink, Outlet } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useCurrentBusiness } from '../../lib/business';
import { MENU_NOTE } from './menuData';

export function MenuLayout() {
  const { businessId } = useCurrentBusiness();
  return (
    <>
      <PageHeader title="Menu & prices" />
      <nav aria-label="Menu" className="subnav">
        <NavLink to="/menu" end>
          Items
        </NavLink>
        <NavLink to="/menu/departments">Departments</NavLink>
        <NavLink to="/menu/categories">Sales categories</NavLink>
        <NavLink to="/menu/tenders">Tenders &amp; reasons</NavLink>
        <NavLink to="/menu/import">Import</NavLink>
      </nav>
      <p className="field-hint">{MENU_NOTE}</p>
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
