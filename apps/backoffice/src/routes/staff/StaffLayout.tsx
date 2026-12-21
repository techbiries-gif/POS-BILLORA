import { Link, Outlet } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useCurrentBusiness } from '../../lib/business';

export function StaffLayout() {
  const { businessId } = useCurrentBusiness();
  return (
    <>
      <PageHeader title="Staff & PINs" />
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
