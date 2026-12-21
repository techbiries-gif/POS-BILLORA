import { Link } from 'react-router-dom';
import { HubPanel } from './HubPanel';
import { StoreDevices } from './StoreDevices';
import { useHubs, usePrinters, useStoresBusinessId, useStores, useTills } from './storesData';

export function StoreList() {
  const businessId = useStoresBusinessId();
  const stores = useStores(businessId);
  const printers = usePrinters(businessId);
  const tills = useTills(businessId);
  const hubs = useHubs(businessId);
  const failure = stores.error ?? printers.error ?? tills.error ?? hubs.error;
  const ready = stores.data && printers.data && tills.data && hubs.data;

  return (
    <div className="stack">
      <div className="form-actions">
        <Link className="btn btn-primary" to="/stores/new">
          New store
        </Link>
      </div>
      {failure ? (
        <p className="form-error" role="alert">
          Could not load stores: {failure.message}
        </p>
      ) : null}
      {!ready && !failure ? <p role="status">Loading…</p> : null}
      {ready && stores.data.length === 0 ? <p>No stores yet.</p> : null}
      {ready
        ? stores.data.map((s) => (
            <section key={s.id} className="card" aria-labelledby={`store-${s.id}`}>
              <h2 id={`store-${s.id}`}>{s.name}</h2>
              <p>
                Branch <span className="num">{s.branch_code}</span>
                {s.address ? ` · ${s.address}` : ''} · {s.active ? 'Active' : 'Inactive'}{' '}
                <Link to={`/stores/${s.id}`} aria-label={`Edit store ${s.name}`}>
                  Edit store
                </Link>
              </p>
              <HubPanel store={s} hubs={hubs.data} businessId={businessId} />
              <StoreDevices
                store={s}
                printers={printers.data.filter((p) => p.store_id === s.id)}
                tills={tills.data.filter((t) => t.store_id === s.id)}
                hubs={hubs.data}
                businessId={businessId}
              />
            </section>
          ))
        : null}
    </div>
  );
}
