import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Table } from '../../components/Table';
import { useWhoami } from '../../lib/auth';
import { useSupabase } from '../../lib/supabase';
import { PairDeviceDialog } from './PairDeviceDialog';
import { FinishRetireDialog, ReasonDialog, RetireTillDialog } from './TillRetireDialogs';
import {
  formatWhen,
  hubAddress,
  usePairingStatus,
  useTillOverview,
  type HubRow,
  type PrinterRow,
  type StoreRow,
  type TillOverviewRow,
  type TillRow,
  type TillStatus,
} from './storesData';

const PAIR_ERRORS: Record<string, string> = {
  not_authorized: 'Only the owner or an admin can pair devices.',
  till_inactive: "This till has been retired, so it can't be paired.",
};

const RETIRE_ERRORS: Record<string, string> = {
  not_authorized: 'Only the owner or an admin can remove a till.',
  till_not_active: 'This till is already being removed.',
  till_not_retiring: 'This till is not being removed.',
  till_not_retired: 'This till has not been retired.',
  till_has_records:
    'This till has sent records, so it cannot be finished here. It retires itself once everything has arrived.',
  till_was_paired:
    'This till was set up with a device, so it cannot be finished here. Wait for its sales to arrive, or ask support to close it.',
  till_sealed: 'This till has already closed its records for good. It cannot be kept or reopened.',
  reason_required: 'Give a reason of at least 10 characters.',
};

/** The owner pressed "Keep till" just as the till sealed (the RPC raised `till_sealed`): no grace period. */
export const KEEP_SEALED_TEXT =
  "This till has already finished retiring and can't be kept. Set up a new till instead.";

function retireError(message: string): string {
  const key = Object.keys(RETIRE_ERRORS).find((k) => message.includes(k));
  return (key && RETIRE_ERRORS[key]) || "That didn't work. Try again.";
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-PH')} ${n === 1 ? one : many}`;

/** "Retiring - waiting for 2 sales", "Retired", ... */
export function statusText(
  status: TillStatus,
  retiredBy: TillRow['retired_by'],
  o?: TillOverviewRow,
) {
  if (status === 'active') return { label: 'Active', detail: null };
  if (status === 'retired')
    return {
      label: 'Retired',
      detail:
        retiredBy === 'override'
          ? 'closed by support'
          : retiredBy === 'owner'
            ? 'finished by the owner (never used)'
            : null,
    };
  const sales = o?.unsent_sales ?? 0;
  const records = o?.waiting_records ?? 0;
  const detail =
    sales > 0
      ? `waiting for ${plural(sales, 'sale', 'sales')}`
      : records > 0
        ? `waiting for ${plural(records, 'record', 'records')}`
        : 'waiting for the till to finish';
  return { label: 'Retiring', detail };
}

type Action =
  | { kind: 'retire'; till: TillRow }
  | { kind: 'finish'; till: TillRow }
  | { kind: 'force'; till: TillRow }
  | { kind: 'reopen'; till: TillRow };

interface Pairing {
  tillName: string;
  code: string;
  expiresAt: Date;
}

interface StoreDevicesProps {
  store: StoreRow;
  printers: PrinterRow[];
  tills: TillRow[];
  hubs: HubRow[];
  businessId: string;
}

/** A store's printers and tills, with "Pair a device" on each till. */
export function StoreDevices({ store, printers, tills, hubs, businessId }: StoreDevicesProps) {
  const supabase = useSupabase();
  const queryClient = useQueryClient();
  const status = usePairingStatus(businessId);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busyTill, setBusyTill] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const whoami = useWhoami();
  const isPlatformAdmin = whoami.data?.isPlatformAdmin === true;
  const isOwner =
    whoami.data?.memberships.some((m) => m.businessId === businessId && m.role === 'owner') ===
    true;
  const overview = useTillOverview(store.id);
  const overviewByTill = new Map((overview.data ?? []).map((o) => [o.till_id, o]));
  const printerName = new Map(printers.map((p) => [p.id, p.name]));
  const activeUntil = new Map(
    (status.data ?? [])
      .filter((s) => new Date(s.expires_at).getTime() > Date.now())
      .map((s) => [s.till_id, s.expires_at]),
  );

  async function pair(till: TillRow) {
    setError(null);
    setBusyTill(till.id);
    const res = await supabase.rpc('issue_till_pairing_code', { p_till: till.id });
    setBusyTill(null);
    if (res.error || typeof res.data !== 'string') {
      const m = res.error?.message ?? '';
      const key = Object.keys(PAIR_ERRORS).find((k) => m.includes(k));
      return setError((key && PAIR_ERRORS[key]) || "Couldn't issue a pairing code. Try again.");
    }
    setPairing({
      tillName: till.name,
      code: res.data,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    void queryClient.invalidateQueries({
      queryKey: ['stores', 'till_pairing_status', businessId],
    });
  }

  function closeAction() {
    setAction(null);
    setActionError(null);
  }

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['stores', 'tills', businessId] }),
      queryClient.invalidateQueries({ queryKey: ['stores', 'till_sync_overview', store.id] }),
    ]);

  type RpcResult = PromiseLike<{ error: { message: string } | null }>;

  async function run(call: () => RpcResult) {
    setActionBusy(true);
    setActionError(null);
    const res = await call();
    setActionBusy(false);
    if (res.error) return setActionError(retireError(res.error.message));
    await refresh();
    closeAction();
  }

  async function keepTill(till: TillRow) {
    setError(null);
    setBusyTill(till.id);
    const res = await supabase.rpc('cancel_till_retire', { p_till: till.id });
    setBusyTill(null);
    if (res.error) {
      // A sealed till can no longer be kept. Refresh so the row stops offering "Keep till".
      if (res.error.message.includes('till_sealed')) {
        setError(KEEP_SEALED_TEXT);
        await refresh();
        return;
      }
      return setError(retireError(res.error.message));
    }
    await refresh();
  }

  return (
    <div className="stack">
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <Table
        caption={`Printers at ${store.name}`}
        columns={['Name', 'Address', 'Paper', 'Status', '']}
        isEmpty={printers.length === 0}
        empty="No printers yet."
      >
        {printers.map((p) => (
          <tr key={p.id}>
            <td>{p.name}</td>
            <td className="num">
              {p.host}:{p.port}
            </td>
            <td>{p.width} columns</td>
            <td>{p.active ? 'Active' : 'Inactive'}</td>
            <td>
              <Link
                className="btn btn-quiet"
                to={`/stores/${store.id}/printers/${p.id}`}
                aria-label={`Edit printer ${p.name}`}
              >
                Edit
              </Link>
            </td>
          </tr>
        ))}
      </Table>
      <Table
        caption={`Tills at ${store.name}`}
        columns={['Name', 'MIN', 'Receipt printer', 'Pairing', 'Status', '']}
        isEmpty={tills.length === 0}
        empty="No tills yet."
      >
        {tills.map((t) => {
          const until = activeUntil.get(t.id);
          const o = overviewByTill.get(t.id);
          const state = statusText(
            t.status ?? (t.active ? 'active' : 'retired'),
            t.retired_by ?? null,
            o,
          );
          const retiring = state.label === 'Retiring';
          const retired = state.label === 'Retired';
          return (
            <tr key={t.id}>
              <td>{t.name}</td>
              <td className="num">{t.min}</td>
              <td>{(t.receipt_printer_id && printerName.get(t.receipt_printer_id)) || 'None'}</td>
              <td>{until ? `Code active until ${formatWhen(until)}` : 'No active code'}</td>
              <td>
                <span className={retiring ? 'badge badge-warn' : 'badge'}>{state.label}</span>
                {state.detail ? <span className="field-hint"> {state.detail}</span> : null}
              </td>
              <td>
                <Link
                  className="btn btn-quiet"
                  to={`/stores/${store.id}/tills/${t.id}`}
                  aria-label={`Edit till ${t.name}`}
                >
                  Edit
                </Link>{' '}
                {retired ? null : (
                  <Button
                    variant="quiet"
                    loading={busyTill === t.id}
                    aria-label={`Pair a device to ${t.name}`}
                    onClick={() => void pair(t)}
                  >
                    Pair a device
                  </Button>
                )}{' '}
                {state.label === 'Active' ? (
                  <Button
                    variant="quiet"
                    aria-label={`Remove till ${t.name}`}
                    onClick={() => setAction({ kind: 'retire', till: t })}
                  >
                    Remove till
                  </Button>
                ) : null}
                {retiring && !o?.sealed ? (
                  <Button
                    variant="quiet"
                    loading={busyTill === t.id}
                    aria-label={`Keep till ${t.name}`}
                    onClick={() => void keepTill(t)}
                  >
                    Keep till
                  </Button>
                ) : null}
                {retiring && isOwner && o?.can_finish_unused === true ? (
                  <Button
                    variant="quiet"
                    aria-label={`Finish retiring ${t.name}`}
                    onClick={() => setAction({ kind: 'finish', till: t })}
                  >
                    Finish retiring
                  </Button>
                ) : null}
                {retiring && isPlatformAdmin ? (
                  <Button
                    variant="quiet"
                    aria-label={`Force retire ${t.name}`}
                    onClick={() => setAction({ kind: 'force', till: t })}
                  >
                    Force retire
                  </Button>
                ) : null}
                {retired && t.retired_by === 'override' && isPlatformAdmin ? (
                  <Button
                    variant="quiet"
                    aria-label={`Reopen ${t.name}`}
                    onClick={() => setAction({ kind: 'reopen', till: t })}
                  >
                    Reopen
                  </Button>
                ) : null}
              </td>
            </tr>
          );
        })}
      </Table>
      <div className="form-actions">
        <Link className="btn btn-quiet" to={`/stores/${store.id}/printers/new`}>
          Add printer
        </Link>
        <Link className="btn btn-quiet" to={`/stores/${store.id}/tills/new`}>
          Add till
        </Link>
      </div>
      {action?.kind === 'retire' ? (
        <RetireTillDialog
          tillName={action.till.name}
          overview={overviewByTill.get(action.till.id)}
          busy={actionBusy}
          error={actionError}
          onClose={closeAction}
          onConfirm={() => void run(() => supabase.rpc('retire_till', { p_till: action.till.id }))}
        />
      ) : null}
      {action?.kind === 'finish' ? (
        <FinishRetireDialog
          tillName={action.till.name}
          busy={actionBusy}
          error={actionError}
          onClose={closeAction}
          onConfirm={() =>
            void run(() =>
              supabase.rpc('owner_finish_unused_till_retire', { p_till: action.till.id }),
            )
          }
        />
      ) : null}
      {action?.kind === 'force' ? (
        <ReasonDialog
          title={`Force retire ${action.till.name}?`}
          warning="Use this only for a till that is lost, stolen or dead. Any sales still on the device will be refused by the hub and can never be recovered."
          confirmLabel="Force retire"
          busy={actionBusy}
          error={actionError}
          onClose={closeAction}
          onConfirm={(reason) =>
            void run(() =>
              supabase.rpc('support_force_retire_till', {
                p_till: action.till.id,
                p_reason: reason,
              }),
            )
          }
        />
      ) : null}
      {action?.kind === 'reopen' ? (
        <ReasonDialog
          title={`Reopen ${action.till.name}?`}
          warning="The till goes back to Retiring so it can still send the sales it holds. It stops taking new sales."
          confirmLabel="Reopen"
          busy={actionBusy}
          error={actionError}
          onClose={closeAction}
          onConfirm={(reason) =>
            void run(() =>
              supabase.rpc('support_reopen_till', { p_till: action.till.id, p_reason: reason }),
            )
          }
        />
      ) : null}
      {pairing ? (
        <PairDeviceDialog
          tillName={pairing.tillName}
          code={pairing.code}
          expiresAt={pairing.expiresAt}
          hubAddress={hubAddress(hubs, store.id)}
          onClose={() => setPairing(null)}
        />
      ) : null}
    </div>
  );
}
