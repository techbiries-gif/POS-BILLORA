import { useEffect, useId, useMemo, useState } from 'react';
import {
  businessDateFor,
  type Invoice,
  type InvoiceId,
  type JournalEvent,
  type MasterDataSnapshot,
  type PrintDoc,
  type UserId,
} from '../core';
import { tillDb } from '../db/instance';
import { useTillState } from '../db/journal';
import { documentNoOf } from '../print/printer';
import { refundedQtyFrom, type LookedUpInvoice } from '../sale/refund';
import { voidSale, VoidRefused } from '../sale/voidSale';
import { reprint, reprintDoc, ReprintRefused } from '../sale/reprint';
import { RefundScreen, type RefundScreenProps } from './RefundScreen';
import { useConnectivity } from '../sync/connectivity';
import { hubClient, type HubClient } from '../sync/hubClient';
import { useMasterData } from '../sync/masterData';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Money } from '../ui/Money';
import { ReceiptPreview } from '../ui/ReceiptPreview';
import { clockTime } from '../ui/manilaTime';
import './transactions.css';

export interface TransactionsScreenProps {
  onBack: () => void;
  actorId: UserId;
  /** Test seam; defaults to this till's journal in IndexedDB. */
  load?: () => Promise<JournalEvent[]>;
  /** Test seam; defaults to the hub client. */
  lookup?: HubClient['lookupInvoice'];
  /** Test seam; defaults to the connectivity monitor. */
  online?: boolean;
  /** Test seam; defaults to the real master data. */
  master?: MasterDataSnapshot | null;
  /** Test seam; defaults to `voidSale`. */
  void?: typeof voidSale;
  /** Test seam; defaults to `reprint`. */
  reprint?: typeof reprint;
  /** Test seam; passed to the refund screen. */
  refund?: RefundScreenProps['run'];
}

const defaultLoad = (): Promise<JournalEvent[]> => tillDb().journal.orderBy('seq').toArray();

const OFFLINE_MESSAGE = "Only this till's invoices are available offline";

/** The number part of a document number: '0000000123' -> '123', 'T-000012' -> '12'. */
const numberPart = (docNo: string): string => docNo.replace(/^\D+/, '').replace(/^0+(?=\d)/, '');

export const matchesDocNo = (docNo: string, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  if (docNo.toLowerCase().includes(q)) return true;
  const digits = q.replace(/^0+(?=\d)/, '');
  return /^\d+$/.test(digits) && numberPart(docNo).endsWith(digits);
};

type Row =
  | { kind: 'sale'; event: JournalEvent; invoice: Invoice; docNo: string }
  | { kind: 'void'; event: JournalEvent; docNo: string; label: string; against: string }
  | { kind: 'refund'; event: JournalEvent; docNo: string; label: string; against: string }
  | { kind: 'reading'; event: JournalEvent; docNo: string; label: string };

const toRow = (e: JournalEvent): Row | null => {
  switch (e.type) {
    case 'sale.completed':
      return {
        kind: 'sale',
        event: e,
        invoice: e.payload.invoice,
        docNo: e.payload.invoice.documentNo,
      };
    case 'invoice.voided':
      return {
        kind: 'void',
        event: e,
        docNo: e.payload.slipDocumentNo,
        label: 'Void slip',
        against: e.payload.invoiceDocumentNo,
      };
    case 'refund.issued':
      return {
        kind: 'refund',
        event: e,
        docNo: e.payload.slipDocumentNo,
        label: 'Refund slip',
        against: e.payload.originalDocumentNo,
      };
    case 'reading.x':
      return { kind: 'reading', event: e, docNo: documentNoOf(e), label: 'X reading' };
    case 'reading.z':
      return { kind: 'reading', event: e, docNo: documentNoOf(e), label: 'Z reading' };
    default:
      return null;
  }
};

const timeOf = clockTime;

function SaleDetail({ invoice, status }: { invoice: Invoice; status: string }): React.ReactElement {
  return (
    <div className="txn__detail-body">
      <p className="txn__meta">
        {invoice.salesCategoryName} · {invoice.training ? 'TRAINING · ' : ''}
        {status}
      </p>
      <ul className="txn__lines" aria-label="Lines">
        {invoice.lines.map((l) => (
          <li key={l.lineId}>
            <span>
              {l.name} × {l.qty}
            </span>
            <Money value={l.gross} />
          </li>
        ))}
      </ul>
      <dl className="txn__totals">
        <div>
          <dt>Total due</dt>
          <dd>
            <Money value={invoice.totals.totalDue} />
          </dd>
        </div>
        {invoice.payments.map((p, i) => (
          <div key={`${p.tenderTypeId}-${String(i)}`}>
            <dt>
              Paid — {p.kind}
              {p.reference === undefined ? '' : ` (${p.reference})`}
            </dt>
            <dd>
              <Money value={p.amount} />
            </dd>
          </div>
        ))}
        <div>
          <dt>Change</dt>
          <dd>
            <Money value={invoice.change} />
          </dd>
        </div>
      </dl>
    </div>
  );
}

function VoidSaleDialog({
  invoice,
  reasons,
  actorId,
  run,
  onClose,
  onDone,
}: {
  invoice: Invoice;
  reasons: { id: string; label: string }[];
  actorId: UserId;
  run: typeof voidSale;
  onClose: () => void;
  onDone: (slipDocNo: string) => void;
}): React.ReactElement {
  const group = useId();
  const [reasonId, setReasonId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const confirm = async (): Promise<void> => {
    if (reasonId === '' || busy) return;
    setBusy(true);
    setError('');
    try {
      const ev = await run(invoice.id, reasonId, { actorId });
      if (ev !== null && ev.type === 'invoice.voided') onDone(ev.payload.slipDocumentNo);
      else if (ev === null) setBusy(false);
    } catch (err) {
      setError(err instanceof VoidRefused ? err.message : "Couldn't void the invoice");
      setBusy(false);
    }
  };

  return (
    <Dialog title="Void sale" onClose={onClose}>
      <p>
        Invoice <strong>{invoice.documentNo}</strong> — <Money value={invoice.totals.totalDue} />
      </p>
      <fieldset className="txn__reasons">
        <legend>Reason</legend>
        {reasons.map((r) => (
          <label key={r.id} className="txn__reason">
            <input
              type="radio"
              name={group}
              value={r.id}
              checked={reasonId === r.id}
              onChange={() => setReasonId(r.id)}
            />
            {r.label}
          </label>
        ))}
      </fieldset>
      <p role="alert" className="txn__error">
        {error}
      </p>
      <div className="txn__actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" disabled={reasonId === '' || busy} onClick={() => void confirm()}>
          Confirm void
        </Button>
      </div>
    </Dialog>
  );
}

export function TransactionsScreen({
  onBack,
  actorId,
  load = defaultLoad,
  lookup,
  online,
  master: masterProp,
  void: voidFn = voidSale,
  refund: refundFn,
  reprint: reprintFn = reprint,
}: TransactionsScreenProps): React.ReactElement {
  const state = useTillState();
  const liveMaster = useMasterData();
  const master = masterProp === undefined ? liveMaster : masterProp;
  const connectivity = useConnectivity();
  const isOnline = online ?? connectivity.state === 'online';

  const [events, setEvents] = useState<JournalEvent[]>([]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [notice, setNotice] = useState('');
  const [reprinted, setReprinted] = useState<{ docNo: string; doc: PrintDoc | null } | null>(null);
  const [reprintBusy, setReprintBusy] = useState(false);

  const [otherTill, setOtherTill] = useState('');
  const [otherDoc, setOtherDoc] = useState('');
  const [otherMsg, setOtherMsg] = useState('');
  const [other, setOther] = useState<{ found: LookedUpInvoice; status: string } | null>(null);
  const [refunding, setRefunding] = useState<{ invoice: Invoice; other?: LookedUpInvoice } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    void load().then((rows) => {
      if (!cancelled) setEvents(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [load, state.lastSeq]);

  const today = useMemo(() => {
    const cutoff = master?.store.businessDayCutoff ?? '00:00';
    return businessDateFor(new Date().toISOString() as never, cutoff);
  }, [master]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const e of events) {
      if (e.businessDate !== today) continue;
      const r = toRow(e);
      if (r !== null) out.push(r);
    }
    return out.reverse(); // newest first
  }, [events, today]);

  const shown = rows.filter((r) => matchesDocNo(r.docNo, query));
  const selected = rows.find((r) => r.kind === 'sale' && r.invoice.id === selectedId);

  const statusOf = (id: InvoiceId): string => {
    const rec = state.invoicesById.get(id);
    if (rec?.voided === true) return 'Voided';
    const qty = rec === undefined ? 0 : Object.values(rec.refundedQty).reduce((a, b) => a + b, 0);
    return qty > 0 ? `Refunded ${String(qty)}` : '';
  };

  const reasons = (master?.voidReasons ?? [])
    .filter((r) => r.kind === 'invoice-void' && r.active)
    .map((r) => ({ id: r.id, label: r.label }));

  const doReprint = async (source: JournalEvent, docNo: string): Promise<void> => {
    if (reprintBusy) return;
    setReprintBusy(true);
    setNotice('');
    try {
      const outcome = await reprintFn(source.eventId, {
        actorId,
        ...(master === null ? {} : { master }),
      });
      let doc: PrintDoc | null = null;
      try {
        if (master !== null) doc = reprintDoc(source, events, master);
      } catch {
        doc = null; // e.g. a refund slip of another till's invoice: nothing local to render
      }
      setReprinted({ docNo, doc });
      if (outcome === 'failed') setNotice(`Reprint of ${docNo} did not print`);
    } catch (err) {
      setNotice(err instanceof ReprintRefused ? err.message : "Couldn't reprint this document");
    } finally {
      setReprintBusy(false);
    }
  };

  const find = async (): Promise<void> => {
    setOther(null);
    setOtherMsg('');
    if (!isOnline) {
      setOtherMsg(OFFLINE_MESSAGE);
      return;
    }
    const till = otherTill.trim();
    const doc = otherDoc.trim();
    if (till === '' || doc === '') {
      setOtherMsg('Enter the till and the document number');
      return;
    }
    try {
      const res = await (lookup ?? ((t, d) => hubClient().lookupInvoice(t as never, d)))(
        till as never,
        doc,
      );
      if (res === null || res.sale.type !== 'sale.completed') {
        setOtherMsg('No invoice found');
        return;
      }
      const voided = res.adjustments.some((a) => a.type === 'invoice.voided');
      setSelectedId(null); // the found invoice must replace a selected local one in the detail pane
      setOther({
        found: { invoice: res.sale.payload.invoice, adjustments: res.adjustments },
        status: voided ? 'Voided' : '',
      });
    } catch {
      setOtherMsg("Couldn't reach the hub — try again");
    }
  };

  if (refunding !== null) {
    const { invoice, other: hubSide } = refunding;
    const already =
      hubSide === undefined
        ? (state.invoicesById.get(invoice.id)?.refundedQty ?? {})
        : refundedQtyFrom(invoice.id, [...hubSide.adjustments, ...events]);
    return (
      <RefundScreen
        invoice={invoice}
        alreadyRefunded={already}
        actorId={actorId}
        master={master}
        {...(hubSide === undefined ? {} : { other: hubSide })}
        {...(refundFn === undefined ? {} : { run: refundFn })}
        onCancel={() => setRefunding(null)}
        onDone={(ev) => {
          setRefunding(null);
          setOther(null);
          if (ev.type === 'refund.issued')
            setNotice(`Refunded — refund slip ${ev.payload.slipDocumentNo}`);
        }}
      />
    );
  }

  return (
    <div className="txn">
      <div className="txn__head">
        <h1 className="txn__title">Transactions</h1>
        <Button onClick={onBack}>Back</Button>
      </div>
      {notice === '' ? null : (
        <p role="status" className="txn__notice">
          {notice}
        </p>
      )}
      <div className="txn__cols">
        <section className="txn__list" aria-label="This till's documents">
          <label className="txn__search">
            Document no.
            <input
              type="search"
              value={query}
              autoComplete="off"
              placeholder="e.g. 3 or 0000000003"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {shown.length === 0 ? (
            <p className="txn__empty">No documents for this business day.</p>
          ) : (
            <ul className="txn__rows">
              {shown.map((r) => {
                const isSale = r.kind === 'sale';
                const status = isSale ? statusOf(r.invoice.id) : '';
                return (
                  <li key={r.event.eventId}>
                    {isSale ? (
                      <button
                        type="button"
                        className="txn__row"
                        aria-pressed={selectedId === r.invoice.id}
                        onClick={() => {
                          setSelectedId(r.invoice.id);
                          setNotice('');
                        }}
                      >
                        <span className="txn__docno">{r.docNo}</span>
                        <span className="txn__time">{timeOf(r.event.occurredAt)}</span>
                        <Money value={r.invoice.totals.totalDue} />
                        <span
                          className={status === 'Voided' ? 'txn__tag txn__tag--void' : 'txn__tag'}
                        >
                          {status}
                        </span>
                      </button>
                    ) : (
                      <div className="txn__row txn__row--static">
                        <span className="txn__docno">{r.docNo}</span>
                        <span className="txn__time">{timeOf(r.event.occurredAt)}</span>
                        <span className="txn__kind">
                          {r.label}
                          {r.kind === 'void' || r.kind === 'refund' ? ` for ${r.against}` : ''}
                        </span>
                        <Button
                          variant="quiet"
                          aria-label={`Reprint ${r.label} ${r.docNo}`}
                          disabled={reprintBusy}
                          onClick={() => void doReprint(r.event, r.docNo)}
                        >
                          Reprint
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <fieldset className="txn__other">
            <legend>Find another till&apos;s invoice</legend>
            <label>
              Till
              <input
                value={otherTill}
                onChange={(e) => setOtherTill(e.target.value)}
                autoComplete="off"
              />
            </label>
            <label>
              Invoice no.
              <input
                value={otherDoc}
                onChange={(e) => setOtherDoc(e.target.value)}
                autoComplete="off"
              />
            </label>
            <Button onClick={() => void find()}>Find</Button>
            <p role="status" className="txn__error">
              {otherMsg}
            </p>
          </fieldset>
        </section>

        <section className="txn__detail" aria-label="Invoice detail">
          {selected !== undefined && selected.kind === 'sale' ? (
            <>
              <h2 className="txn__subtitle">Invoice {selected.docNo}</h2>
              <SaleDetail invoice={selected.invoice} status={statusOf(selected.invoice.id)} />
              <div className="txn__actions">
                <Button
                  variant="danger"
                  disabled={statusOf(selected.invoice.id) === 'Voided'}
                  onClick={() => setVoiding(true)}
                >
                  Void sale
                </Button>
                <Button
                  disabled={statusOf(selected.invoice.id) === 'Voided'}
                  onClick={() => setRefunding({ invoice: selected.invoice })}
                >
                  Refund…
                </Button>
                <Button
                  disabled={reprintBusy}
                  onClick={() => void doReprint(selected.event, selected.docNo)}
                >
                  Reprint
                </Button>
              </div>
            </>
          ) : other !== null ? (
            <>
              <h2 className="txn__subtitle">Invoice {other.found.invoice.documentNo}</h2>
              <p className="txn__meta">
                Another till&apos;s invoice. It can&apos;t be voided here; use a refund.
              </p>
              <SaleDetail invoice={other.found.invoice} status={other.status} />
              <div className="txn__actions">
                <Button
                  disabled={!isOnline || other.status === 'Voided'}
                  onClick={() => setRefunding({ invoice: other.found.invoice, other: other.found })}
                >
                  Refund…
                </Button>
              </div>
            </>
          ) : (
            <p className="txn__empty">Select an invoice to see its detail.</p>
          )}
        </section>
      </div>
      {reprinted === null ? null : (
        <Dialog title={`Reprint ${reprinted.docNo}`} onClose={() => setReprinted(null)}>
          {reprinted.doc === null ? (
            <p>Sent to the printer.</p>
          ) : (
            <ReceiptPreview doc={reprinted.doc} width={master?.receiptPrinter?.width ?? 48} />
          )}
          <div className="txn__actions">
            <Button onClick={() => setReprinted(null)}>Close</Button>
          </div>
        </Dialog>
      )}
      {voiding && selected !== undefined && selected.kind === 'sale' ? (
        <VoidSaleDialog
          invoice={selected.invoice}
          reasons={reasons}
          actorId={actorId}
          run={voidFn}
          onClose={() => setVoiding(false)}
          onDone={(slip) => {
            setVoiding(false);
            setNotice(`Voided — void slip ${slip}`);
          }}
        />
      ) : null}
    </div>
  );
}
