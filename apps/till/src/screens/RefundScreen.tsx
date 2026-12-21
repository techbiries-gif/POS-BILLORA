import { useId, useMemo, useState } from 'react';
import {
  CoreError,
  computeRefund,
  formatPesos,
  printDocFor,
  type Invoice,
  type InvoiceTotals,
  type JournalEvent,
  type MasterDataSnapshot,
  type Payment,
  type UserId,
} from '../core';
import { refund as defaultRefund, RefundRefused, type LookedUpInvoice } from '../sale/refund';
import { useMasterData } from '../sync/masterData';
import { Button } from '../ui/Button';
import { Money } from '../ui/Money';
import { ReceiptPreview } from '../ui/ReceiptPreview';
import './refund.css';

export interface RefundScreenProps {
  invoice: Invoice;
  /** Quantities already refunded per line id (counted from `refund.issued` events). */
  alreadyRefunded: Record<string, number>;
  onDone: (event: JournalEvent) => void;
  onCancel: () => void;
  actorId: UserId;
  /** Set when the invoice belongs to another till (looked up from the hub while online). */
  other?: LookedUpInvoice;
  /** Test seam; defaults to the real master data. */
  master?: MasterDataSnapshot | null;
  /** Test seam; defaults to `refund`. */
  run?: typeof defaultRefund;
}

/** The lines of a refund that were chosen, in sale order. */
const chosen = (qtys: Record<string, number>): Array<{ lineId: string; qty: number }> =>
  Object.entries(qtys)
    .filter(([, qty]) => qty > 0)
    .map(([lineId, qty]) => ({ lineId, qty }));

const PREVIEW_ROWS: Array<[keyof InvoiceTotals, string]> = [
  ['grossSales', 'Items'],
  ['serviceCharge', 'Service charge reversed'],
  ['serviceChargeVat', 'VAT on service charge reversed'],
  ['scPwdVatRemoved', 'SC/PWD VAT removed (reversed)'],
  ['scDiscount', 'Senior discount reversed'],
  ['pwdDiscount', 'PWD discount reversed'],
  ['vatAmount', 'VAT included'],
];

export function RefundScreen({
  invoice,
  alreadyRefunded,
  onDone,
  onCancel,
  actorId,
  other,
  master: masterProp,
  run = defaultRefund,
}: RefundScreenProps): React.ReactElement {
  const liveMaster = useMasterData();
  const master = masterProp === undefined ? liveMaster : masterProp;
  const reasonGroup = useId();
  const tenderGroup = useId();

  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [reasonId, setReasonId] = useState('');
  const [tenderId, setTenderId] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<JournalEvent | null>(null);

  const reasons = (master?.voidReasons ?? []).filter((r) => r.kind === 'refund' && r.active);
  const tenders = (master?.tenderTypes ?? []).filter((t) => t.active);
  const defaultTender = tenders.find((t) => t.kind === 'cash') ?? tenders[0];
  const tender = tenders.find((t) => t.id === tenderId) ?? defaultTender;

  const lines = chosen(qtys);
  const quote = useMemo((): { totals: InvoiceTotals } | { message: string } | null => {
    if (master === null || lines.length === 0) return null;
    try {
      return {
        totals: computeRefund(invoice, lines, alreadyRefunded),
      };
    } catch (err) {
      if (err instanceof CoreError) return { message: err.message };
      throw err;
    }
    // `lines` is derived from `qtys`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, qtys, master, alreadyRefunded]);

  const totals = quote !== null && 'totals' in quote ? quote.totals : null;

  const step = (lineId: string, remaining: number, by: 1 | -1): void => {
    setQtys((q) => {
      const next = Math.min(remaining, Math.max(0, (q[lineId] ?? 0) + by));
      return { ...q, [lineId]: next };
    });
  };

  const needsRef = tender?.requiresReference === true;
  const canRefund =
    totals !== null &&
    reasonId !== '' &&
    tender !== undefined &&
    (!needsRef || reference.trim() !== '') &&
    !busy;

  const confirm = async (): Promise<void> => {
    if (!canRefund || totals === null || tender === undefined) return;
    setBusy(true);
    setError('');
    // R1: one refund payment, always core's refunded total in the chosen tender.
    const payment: Payment = {
      tenderTypeId: tender.id,
      kind: tender.kind,
      amount: totals.totalDue,
      ...(needsRef ? { reference: reference.trim() } : {}),
    };
    try {
      const ev = await run(invoice.id, lines, reasonId, [payment], {
        actorId,
        ...(other === undefined
          ? {}
          : { online: true, lookupInvoice: () => Promise.resolve(other) }),
      });
      if (ev === null) setBusy(false);
      else setDone(ev);
    } catch (err) {
      setError(err instanceof RefundRefused ? err.message : "Couldn't record the refund");
      setBusy(false);
    }
  };

  if (done !== null) {
    const doc =
      master === null || done.type !== 'refund.issued'
        ? null
        : printDocFor(
            done,
            { master, invoiceById: (id) => (id === invoice.id ? invoice : undefined) },
            { reprint: false },
          );
    return (
      <div className="refund">
        <h1 className="refund__title">Refund recorded</h1>
        <p role="status" className="refund__notice">
          Refund slip {done.type === 'refund.issued' ? done.payload.slipDocumentNo : ''} — hand back{' '}
          {done.type === 'refund.issued' ? <Money value={done.payload.refunded.totalDue} /> : null}
        </p>
        {doc === null ? null : (
          <ReceiptPreview doc={doc} width={master?.receiptPrinter?.width ?? 48} />
        )}
        <div className="refund__actions">
          <Button variant="primary" size="xl" onClick={() => onDone(done)}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="refund">
      <div className="refund__head">
        <h1 className="refund__title">Refund</h1>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
      <p className="refund__meta">
        Invoice <strong>{invoice.documentNo}</strong>
        {other === undefined ? '' : " — another till's invoice"}
      </p>

      <section aria-label="Items to refund" className="refund__panel">
        <h2 className="refund__sub">Items</h2>
        <ul className="refund__lines">
          {invoice.lines.map((l) => {
            const already = alreadyRefunded[l.lineId] ?? 0;
            const remaining = l.qty - already;
            const qty = qtys[l.lineId] ?? 0;
            return (
              <li key={l.lineId} className="refund__line">
                <span className="refund__name">
                  {l.name}
                  <span className="refund__muted">
                    {' '}
                    sold {l.qty} · refunded {already} · {remaining} left
                  </span>
                </span>
                <span className="refund__stepper">
                  <Button
                    aria-label={`Fewer ${l.name}`}
                    disabled={qty <= 0}
                    onClick={() => step(l.lineId, remaining, -1)}
                  >
                    −
                  </Button>
                  <output aria-label={`${l.name} to refund`} className="refund__qty">
                    {qty}
                  </output>
                  <Button
                    aria-label={`More ${l.name}`}
                    disabled={qty >= remaining}
                    onClick={() => step(l.lineId, remaining, 1)}
                  >
                    +
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <fieldset className="refund__panel refund__choices">
        <legend>Reason</legend>
        {reasons.map((r) => (
          <label key={r.id} className="refund__choice">
            <input
              type="radio"
              name={reasonGroup}
              value={r.id}
              checked={reasonId === r.id}
              onChange={() => setReasonId(r.id)}
            />
            {r.label}
          </label>
        ))}
      </fieldset>

      <fieldset className="refund__panel refund__choices">
        <legend>Hand back as</legend>
        {tenders.map((t) => (
          <label key={t.id} className="refund__choice">
            <input
              type="radio"
              name={tenderGroup}
              value={t.id}
              checked={tender?.id === t.id}
              onChange={() => setTenderId(t.id)}
            />
            {t.name}
          </label>
        ))}
        {needsRef ? (
          <label className="refund__ref">
            Reference
            <input
              value={reference}
              autoComplete="off"
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
        ) : null}
      </fieldset>

      <section aria-label="Refund amount" className="refund__panel">
        <h2 className="refund__sub">Refund amount</h2>
        {quote === null ? (
          <p className="refund__muted">Choose the items to refund.</p>
        ) : 'message' in quote ? (
          <p role="alert" className="refund__error">
            {quote.message}
          </p>
        ) : (
          <dl className="refund__totals">
            {PREVIEW_ROWS.map(([key, label]) =>
              quote.totals[key] === 0 ? null : (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>
                    <Money value={quote.totals[key]} />
                  </dd>
                </div>
              ),
            )}
            <div className="refund__due">
              <dt>Hand back</dt>
              <dd>
                <Money value={quote.totals.totalDue} />
              </dd>
            </div>
          </dl>
        )}
      </section>

      <p role="alert" className="refund__error">
        {error}
      </p>
      <div className="refund__actions">
        <Button variant="danger" size="xl" disabled={!canRefund} onClick={() => void confirm()}>
          {totals === null ? 'Refund' : `Refund ${formatPesos(totals.totalDue, { peso: true })}`}
        </Button>
      </div>
    </div>
  );
}
