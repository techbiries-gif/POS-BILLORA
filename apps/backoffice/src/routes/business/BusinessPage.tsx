import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { useCurrentBusiness } from '../../lib/business';
import { BusinessSetup } from './BusinessSetup';
import { TaxSettings } from './TaxSettings';

export function BusinessPage() {
  const { businessId } = useCurrentBusiness();
  return (
    <>
      <PageHeader title="Business" />
      {businessId ? (
        <div className="stack">
          <BusinessSetup businessId={businessId} />
          <TaxSettings businessId={businessId} />
        </div>
      ) : (
        <p>
          No businesses yet — create one in <Link to="/admin/businesses">Admin</Link>.
        </p>
      )}
    </>
  );
}
