import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useSession } from '../auth/session';
import {
  formatPesos,
  settlePayments,
  suggestCash,
  type Centavos,
  type Invoice,
  type Payment,
  type ScPwdDetails,
  type TenderType,
  type UserId,
} from '../core';
import { useTillState } from '../db/journal';
import { useCart } from '../sale/cartStore';
import { completeSale, SaleRefused } from '../sale/completeSale';
import { applyPesoKey, pesoValue } from '../shift/pesoEntry';
import { Button } from '../ui/Button';
import { Keypad } from '../ui/Keypad';
import { Money } from '../ui/Money';
import { ScPwdDialog } from './ScPwdDialog';
import '../ui/trainingBanner.css';
import './payment.css';

export interface PaymentScreenProps {
  onBack: () => void;
  /** After "New sale": back to the sales screen with an empty bill. */
  onDone?: () => void;
  /** Test seam; default records the sale as the signed-in user. */
  complete?: (payments: Payment[]) => Promise<Invoice>;
}

/** "SC/PWD" or, once applied, e.g. "SC/PWD ✓ 1 SC" / "SC/PWD ✓ 1 SC, 2 PWD". */
function scPwdLabel(d: ScPwdDetails | null): string {
  if (d === null) return 'SC/PWD';
  const sc = d.holders.filter((h) => h.kind === 'SC').length;
  const pwd = d.holders.length - sc;
  const parts = [
    ...(sc > 0 ? [`${String(sc)} SC`] : []),
    ...(pwd > 0 ? [`${String(pwd)} PWD`] : []),
  ];
  return `SC/PWD ✓ ${parts.join(', ')}`;
}

const money = (c: Centavos): string => formatPesos(c, { peso: true });

export function PaymentScreen({
  onBack,
  onDone,
  complete,
}: PaymentScreenProps): React.ReactElement {
  const view = useCart();
  const { inTraining } = useTillState();
  const { user } = useSession();
  const [payments, setPayments] = useState<Payment[]>([]);
  const [tenderId, setTenderId] = useState<string | null>(null);
  const [buf, setBuf] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [scPwdOpen, setScPwdOpen] = useState(false);
  const busyRef = useRef(false);
  const padRef = useRef<HTMLDivElement>(null);
  const completeRef = useRef<HTMLButtonElement>(null);
  const newSaleRef = useRef<HTMLButtonElement>(null);

  const tenders: TenderType[] = useMemo(
    () => (view?.master.tenderTypes ?? []).filter((t) => t.active),
    [view],
  );
  const tender = tenders.find((t) => t.id === tenderId) ?? tenders[0];
  const totals = view?.quote.totals;
  const due = totals?.totalDue;
  const settled =
    due === undefined ? null : settlePayments(due, payments, view?.master.tenderTypes ?? []);
  const remaining = settled?.remaining;
  const canComplete = settled !== null && settled.remaining === 0 && payments.length > 0;

  useEffect(() => {
    if (invoice !== null) newSaleRef.current?.focus();
    else padRef.current?.focus();
  }, [invoice]);

  if (invoice !== null) {
    return (
      <div className="pay pay--done">
        <div className="pay__done">
          <h1 className="pay__title">Sale complete</h1>
          <p className="pay__doc">
            {invoice.training ? 'Training — not a sales invoice' : 'Invoice'}{' '}
            <span className="pay__mono">{invoice.documentNo}</span>
          </p>
          <div className="pay__change" role="status" data-testid="change">
            <span className="pay__change-label">Change</span>
            <span className="pay__change-value">{money(invoice.change)}</span>
          </div>
          <Button ref={newSaleRef} variant="primary" size="xl" onClick={() => (onDone ?? onBack)()}>
            New sale
          </Button>
        </div>
      </div>
    );
  }

  if (view === null || totals === undefined || due === undefined || remaining === undefined) {
    return (
      <div className="pay pay--done">
        <div className="pay__done">
          <h1 className="pay__title">Payment</h1>
          <p className="pay__muted">There is nothing on the bill.</p>
          <Button onClick={onBack}>Back</Button>
        </div>
      </div>
    );
  }

  const quick = tender?.kind === 'cash' && remaining > 0 ? suggestCash(remaining) : [];

  const addPayment = (t: TenderType, amount: Centavos, ref: string): boolean => {
    setError('');
    if (amount <= 0) {
      setError('Enter an amount');
      return false;
    }
    if (t.requiresReference && ref.trim() === '') {
      setError(`${t.name} needs a reference (approval code or transaction number)`);
      return false;
    }
    if (!t.allowsChange && amount > remaining) {
      setError(`${t.name} can't be more than the amount remaining`);
      return false;
    }
    const p: Payment = {
      tenderTypeId: t.id,
      kind: t.kind,
      amount,
      ...(t.requiresReference ? { reference: ref.trim() } : {}),
    };
    setPayments((prev) => [...prev, p]);
    setBuf('');
    setReference('');
    return true;
  };

  const addTyped = (): void => {
    if (tender === undefined) return;
    const amount = buf === '' ? remaining : pesoValue(buf);
    if (addPayment(tender, amount, reference)) {
      window.setTimeout(() => completeRef.current?.focus(), 0);
    }
  };

  const doComplete = async (): Promise<void> => {
    if (busyRef.current || !canComplete) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const run =
        complete ?? ((ps: Payment[]) => completeSale(ps, { actorId: (user?.id ?? '') as UserId }));
      setInvoice(await run(payments));
    } catch (err) {
      setError(
        err instanceof SaleRefused || err instanceof Error
          ? err.message
          : "Couldn't complete the sale",
      );
      busyRef.current = false;
      setBusy(false);
    }
  };

  const onRootKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onBack();
    } else if (e.key === 'Enter') {
      const t = e.target as HTMLElement;
      if (t.closest('button, input, .dl-keypad') === null && canComplete) {
        e.preventDefault();
        void doComplete();
      }
    }
  };

  const row = (label: string, value: Centavos): React.ReactElement => (
    <div className="pay__row">
      <dt>{label}</dt>
      <dd>
        <Money value={value} />
      </dd>
    </div>
  );

  return (
    <div className="pay" data-training={inTraining} onKeyDown={onRootKeyDown}>
      {scPwdOpen ? (
        <ScPwdDialog
          onClose={() => setScPwdOpen(false)}
          // The amount due changed, so payments entered against the old amount are cleared.
          onChanged={() => {
            setPayments([]);
            setError('');
          }}
        />
      ) : null}
      <section className="pay__left" aria-label="Amount due">
        <h1 className="pay__title">Payment</h1>
        <div className="pay__due">
          <span className="pay__label">{inTraining ? 'Training total' : 'Amount due'}</span>
          <span className="pay__due-value" data-testid="amount-due" aria-live="polite">
            {money(due)}
          </span>
        </div>
        <div className="pay__remaining" role="status">
          <span>Remaining</span>
          <span className="pay__mono" data-testid="remaining">
            {money(remaining)}
          </span>
        </div>

        <ul className="pay__payments" aria-label="Payments">
          {payments.map((p, i) => (
            <li key={`${p.tenderTypeId}-${String(i)}`} className="pay__payment">
              <span>
                {tenders.find((t) => t.id === p.tenderTypeId)?.name ?? p.tenderTypeId}
                {p.reference !== undefined ? (
                  <span className="pay__muted"> · {p.reference}</span>
                ) : null}
              </span>
              <span className="pay__mono">{money(p.amount)}</span>
              <Button
                variant="quiet"
                aria-label={`Remove ${money(p.amount)} payment`}
                onClick={() => setPayments((prev) => prev.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>

        <dl className="pay__breakdown" aria-label="Breakdown">
          {row('VATable sales', totals.vatableSales)}
          {row('VAT-exempt sales', totals.vatExemptSales)}
          {row('Zero-rated sales', totals.zeroRatedSales)}
          {row('VAT', totals.vatAmount)}
          {row('Senior discount', totals.scDiscount)}
          {row('PWD discount', totals.pwdDiscount)}
          {row('Service charge', totals.serviceCharge)}
          {row('VAT on service charge', totals.serviceChargeVat)}
        </dl>
      </section>

      <section className="pay__right" aria-label="Take payment">
        <div className="pay__tenders" role="group" aria-label="Payment type">
          {tenders.map((t) => (
            <Button
              key={t.id}
              size="xl"
              variant={t.id === tender?.id ? 'primary' : 'quiet'}
              aria-pressed={t.id === tender?.id}
              onClick={() => {
                setTenderId(t.id);
                setBuf('');
                setReference('');
                setError('');
                padRef.current?.focus();
              }}
            >
              {t.name}
            </Button>
          ))}
          <Button
            size="xl"
            variant={view.scPwd === null ? 'quiet' : 'primary'}
            onClick={() => setScPwdOpen(true)}
          >
            {scPwdLabel(view.scPwd)}
          </Button>
        </div>

        {quick.length > 0 ? (
          <div className="pay__quick" role="group" aria-label="Quick cash amounts">
            {quick.map((q, i) => (
              <Button
                key={q}
                size="xl"
                onClick={() => {
                  if (tender !== undefined && addPayment(tender, q, '')) {
                    window.setTimeout(() => completeRef.current?.focus(), 0);
                  }
                }}
              >
                {i === 0 ? `Exact cash ${money(q)}` : money(q)}
              </Button>
            ))}
          </div>
        ) : null}

        {tender?.requiresReference === true ? (
          <label className="pay__field">
            <span className="pay__label">Reference</span>
            <input
              className="pay__input"
              value={reference}
              inputMode="text"
              autoComplete="off"
              onChange={(e) => setReference(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTyped();
                }
              }}
            />
          </label>
        ) : null}

        <div className="pay__entry" role="status" aria-label="Amount to add">
          <span className="pay__label">Amount</span>
          <span className="pay__entry-value">{buf === '' ? money(remaining) : `₱${buf}`}</span>
        </div>
        <div
          ref={padRef}
          tabIndex={-1}
          className="pay__pad"
          onFocus={(e) => {
            if (e.target === padRef.current)
              padRef.current?.querySelector<HTMLElement>('.dl-keypad')?.focus();
          }}
        >
          <Keypad
            label="Payment keypad"
            onKey={(k) => {
              if (k === 'Enter') {
                if (buf === '' && canComplete) void doComplete();
                else addTyped();
              } else setBuf((b) => applyPesoKey(b, k));
            }}
          />
        </div>

        <p className="pay__error" role="alert">
          {error}
        </p>
        <div className="pay__actions">
          <Button onClick={addTyped} disabled={remaining === 0 || tender === undefined}>
            Add payment
          </Button>
          <Button
            ref={completeRef}
            variant="primary"
            size="xl"
            disabled={!canComplete || busy}
            onClick={() => void doComplete()}
          >
            Complete sale
          </Button>
        </div>
        <Button variant="quiet" onClick={onBack}>
          Back to sales
        </Button>
      </section>
    </div>
  );
}
