import { Link, Outlet } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useCurrentBusiness } from '../../lib/business';

export function StoresLayout() {
  const { businessId } = useCurrentBusiness();
  return (
    <>
      <PageHeader title="Stores & tills" />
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
