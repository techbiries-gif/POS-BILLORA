import { NavLink, Outlet } from 'react-router-dom';

/** Error text for admin RPCs/functions: the platform-admin check gets a friendly line. */
export function adminErrorMessage(message: string): string {
  return message.includes('not_platform_admin') ? 'Only the pos-base team can do this.' : message;
}

export function AdminLayout() {
  return (
    <>
      <nav aria-label="Admin" className="subnav">
        <NavLink to="/admin/businesses">Businesses</NavLink>
        <NavLink to="/admin/supplier">Supplier &amp; accreditation</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
