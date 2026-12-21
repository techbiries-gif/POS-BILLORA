import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { useSupabase } from '../../lib/supabase';
import { Modal } from './Modal';
import { activeHub, formatWhen, functionErrorCode, type HubRow, type StoreRow } from './storesData';

const GENERIC = "Couldn't reach the hub service. Try again.";
const MESSAGES: Record<string, string> = {
  forbidden: 'Only the owner or an admin can manage the hub.',
  not_found: 'That store was not found.',
};

interface Claim {
  code: string;
  hostname: string;
  replace: boolean;
}

interface HubPanelProps {
  store: StoreRow;
  hubs: HubRow[];
  businessId: string;
}

/** Hub status for one store, with set up / replace / revoke. Claim codes are shown once. */
export function HubPanel({ store, hubs, businessId }: HubPanelProps) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const hub = activeHub(hubs, store.id);
  const [claim, setClaim] = useState<Claim | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function call(action: 'issue-claim-code' | 'revoke'): Promise<unknown> {
    setError(null);
    setBusy(true);
    let data: unknown = null;
    try {
      const res = await supabase.functions.invoke('hub-credential', {
        body: { action, storeId: store.id },
      });
      if (res.error) {
        const code = await functionErrorCode(res.error);
        setError((code && MESSAGES[code]) || GENERIC);
      } else {
        data = res.data ?? {};
      }
    } catch {
      setError(GENERIC);
    }
    setBusy(false);
    return data;
  }

  async function issue() {
    const replace = hub !== null;
    const data = (await call('issue-claim-code')) as {
      claimCode?: unknown;
      hostname?: unknown;
    } | null;
    if (!data) return;
    if (typeof data.claimCode !== 'string') return setError(GENERIC);
    setClaim({
      code: data.claimCode,
      hostname: typeof data.hostname === 'string' ? data.hostname : '',
      replace,
    });
    void queryClient.invalidateQueries({ queryKey: ['stores', 'hubs', businessId] });
  }

  async function revoke() {
    const data = await call('revoke');
    if (!data) return;
    setRevoking(false);
    void queryClient.invalidateQueries({ queryKey: ['stores', 'hubs', businessId] });
  }

  return (
    <section className="hub-panel" aria-label={`Hub for ${store.name}`}>
      <h3>Hub</h3>
      {hub ? (
        <dl className="hub-facts">
          <dt>Address</dt>
          <dd className="num">{hub.hostname ? `https://${hub.hostname}` : 'Not assigned'}</dd>
          <dt>LAN IP</dt>
          <dd className="num">{hub.lan_ip ?? 'Unknown'}</dd>
          <dt>Last seen</dt>
          <dd>{formatWhen(hub.last_seen_at)}</dd>
        </dl>
      ) : (
        <p>No hub is set up for this store.</p>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <Button
          variant={hub ? 'quiet' : 'primary'}
          loading={busy}
          aria-label={`${hub ? 'Replace hub' : 'Set up hub'} for ${store.name}`}
          onClick={() => void issue()}
        >
          {hub ? 'Replace hub' : 'Set up hub'}
        </Button>
        {hub ? (
          <Button
            variant="danger"
            aria-label={`Revoke hub for ${store.name}`}
            onClick={() => setRevoking(true)}
          >
            Revoke
          </Button>
        ) : null}
      </div>
      {claim ? (
        <Modal
          title={claim.replace ? 'Replacement hub claim code' : 'Hub claim code'}
          onClose={() => setClaim(null)}
        >
          <p className="code-display num" aria-label="Claim code">
            {claim.code}
          </p>
          <p>This code is shown once.</p>
          <p>
            On the hub run:{' '}
            <code className="num">
              {claim.replace ? 'pos-hub restore' : 'pos-hub pair'} {claim.code}
            </code>
          </p>
          {claim.hostname ? (
            <p>
              Hub address: <span className="num">https://{claim.hostname}</span>
            </p>
          ) : null}
          <div className="dialog-actions">
            <Button data-autofocus onClick={() => setClaim(null)}>
              Done
            </Button>
          </div>
        </Modal>
      ) : null}
      {revoking ? (
        <RevokeDialog
          storeName={store.name}
          busy={busy}
          error={error}
          onCancel={() => setRevoking(false)}
          onConfirm={() => void revoke()}
        />
      ) : null}
    </section>
  );
}

function RevokeDialog({
  storeName,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  storeName: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === storeName || typed.trim() === 'REVOKE';
  return (
    <Modal title="Revoke this hub?" onClose={onCancel}>
      <p>
        The hub will stop syncing and tills will lose their connection until you set up a new one.
        Type <strong>{storeName}</strong> or <strong>REVOKE</strong> to confirm.
      </p>
      <Field label="Confirmation" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="danger" disabled={!matches} loading={busy} onClick={onConfirm}>
          Revoke hub
        </Button>
      </div>
    </Modal>
  );
}
