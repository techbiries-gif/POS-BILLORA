import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import {
  resolveLinePrice,
  ZERO,
  type Centavos,
  type CartLine,
  type Plu,
  type SalesCategory,
} from '../core';
import { useTillState } from '../db/journal';
import { cartStore, useCart } from '../sale/cartStore';
import type { CartView } from '../sale/cartStore';
import { useTillStatus } from '../retire/status';
import { refreshMasterData } from '../sync/masterData';
import { sellingGate, zDoneText, type SellingGate } from '../shift/businessDay';
import { applyPesoKey, pesoValue } from '../shift/pesoEntry';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Keypad } from '../ui/Keypad';
import { Money } from '../ui/Money';
import { NoMasterDataScreen } from './NoMasterDataScreen';
import '../ui/trainingBanner.css';
import './sales.css';

export interface SalesScreenProps {
  /** F9 / Pay (Task 13 builds the payment screen). */
  onPay: () => void;
  /** F2. */
  onTransactions: () => void;
  /** F10 and the "Run Z reading" button. */
  onReadings: () => void;
  /** Delete on a bill line. TODO(Task 16): the manager wires VoidLineDialog here. */
  onVoidLine?: (lineId: string) => void;
  /** Test seam; defaults to `sellingGate(new Date())`. */
  gate?: () => SellingGate;
}

const MAX_RESULTS = 8;
const MAX_QTY_DIGITS = 3;
const SALES_PAD: string[][] = [
  ['7', '8', '9'],
  ['4', '5', '6'],
  ['1', '2', '3'],
  ['⌫', '0', 'C'],
  ['Enter'],
];

const KEY_HELP: Array<[string, string]> = [
  ['Type', 'Search by code or name'],
  ['↑ ↓', 'Move through results'],
  ['Enter', 'Add the highlighted item'],
  ['3*', 'Quantity 3 for the next item'],
  ['+ / −', 'Change quantity of the selected line'],
  ['Delete', 'Void the selected line'],
  ['F9', 'Pay'],
  ['F2', 'Transactions'],
  ['F10', 'Readings'],
  ['Esc', 'Clear the search'],
  ['?', 'Show this help'],
];

const defaultGate = (): SellingGate => sellingGate(new Date());

function readGate(fn: () => SellingGate): SellingGate | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** Unit price at the category's price level, from core. Null for open-price or unpriced items. */
function listPrice(plu: Plu, category: SalesCategory): Centavos | null {
  if (plu.openPrice) return null;
  const probe: CartLine = { lineId: 'price-probe', pluId: plu.id, qty: 1 };
  try {
    return resolveLinePrice(probe, plu, category).unitPrice;
  } catch {
    return null;
  }
}

function findResults(plus: Plu[], query: string): Plu[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [];
  const out: Plu[] = [];
  for (const p of plus) {
    if (!p.active) continue;
    if (p.code.toLowerCase().startsWith(q) || p.name.toLowerCase().includes(q)) {
      out.push(p);
      if (out.length === MAX_RESULTS) break;
    }
  }
  return out;
}

function OpenPriceDialog({
  plu,
  onSubmit,
  onCancel,
}: {
  plu: Plu;
  onSubmit: (price: Centavos) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [buf, setBuf] = useState('');
  const value = pesoValue(buf);
  const submit = (): void => {
    if (value > ZERO) onSubmit(value);
  };
  return (
    <Dialog title={`Price for ${plu.name}`} onClose={onCancel}>
      <div className="sales__open-amount" role="status" aria-label="Price">
        <Money value={value} />
      </div>
      <Keypad
        label="Price keypad"
        onKey={(k) => {
          if (k === 'Enter') submit();
          else setBuf((b) => applyPesoKey(b, k));
        }}
      />
      <div className="sales__dialog-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={value <= ZERO} onClick={submit}>
          Add item
        </Button>
      </div>
    </Dialog>
  );
}

function KeysDialog({ onClose }: { onClose: () => void }): React.ReactElement {
  return (
    <Dialog title="Keys" onClose={onClose}>
      <dl className="sales__keys">
        {KEY_HELP.map(([k, what]) => (
          <div key={k} className="sales__keys-row">
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <Button variant="primary" onClick={onClose}>
        Close
      </Button>
    </Dialog>
  );
}

export function SalesScreen(props: SalesScreenProps): React.ReactElement {
  const { onPay, onTransactions, onReadings, onVoidLine } = props;
  const view = useCart();
  const { inTraining } = useTillState();
  const tillStatus = useTillStatus();
  const gateFn = useRef(props.gate ?? defaultGate);
  gateFn.current = props.gate ?? defaultGate;

  const [gate, setGate] = useState<SellingGate | null>(() => readGate(gateFn.current));
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [qtyBuf, setQtyBuf] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [openPrice, setOpenPrice] = useState<{ plu: Plu; qty: number } | null>(null);
  const [billOpen, setBillOpen] = useState(false);
  const [message, setMessage] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const listId = `${ids}-results`;
  const billId = `${ids}-bill`;

  const refreshGate = (): SellingGate | null => {
    const next = readGate(gateFn.current);
    setGate((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    return next;
  };

  useEffect(() => {
    const on = (): void => {
      refreshGate();
    };
    window.addEventListener('focus', on);
    const t = window.setInterval(on, 15_000);
    return () => {
      window.removeEventListener('focus', on);
      window.clearInterval(t);
    };
  }, []);

  const sellable = gate?.ok === true;
  useEffect(() => {
    if (sellable) searchRef.current?.focus();
  }, [sellable]);

  const category: SalesCategory | undefined = view?.master.salesCategories.find(
    (c) => c.id === view.cart.salesCategoryId,
  );
  const results = useMemo(
    () => (view === null ? [] : findResults(view.master.plus, query)),
    [view, query],
  );

  if (view === null) {
    return <NoMasterDataScreen onRetry={() => void refreshMasterData()} />;
  }

  const lines = view.cart.lines;
  const liveLines = lines.filter((l) => l.voided !== true);
  const selectedLine =
    liveLines.find((l) => l.lineId === selectedId) ?? liveLines[liveLines.length - 1] ?? null;
  const totals = view.quote.totals;
  const canPay = sellable && liveLines.length > 0;
  const startBlocked = tillStatus !== 'active' && liveLines.length === 0;
  const hi = results.length === 0 ? 0 : active < results.length ? active : results.length - 1;

  const focusSearch = (): void => searchRef.current?.focus();

  const setQueryRaw = (raw: string): void => {
    setMessage('');
    const m = /^(\d{1,3})\*(.*)$/.exec(raw);
    if (m !== null) {
      const n = Number(m[1]);
      setQtyBuf(n > 0 ? String(n) : '');
      setQuery(m[2] ?? '');
    } else {
      setQuery(raw);
    }
    setActive(0);
  };

  const finishAdd = (lineId: string): void => {
    setSelectedId(lineId);
    setQuery('');
    setQtyBuf('');
    setActive(0);
    focusSearch();
  };

  const addItem = (plu: Plu, qty: number, price?: Centavos): void => {
    const g = refreshGate();
    if (g === null || !g.ok) return;
    try {
      finishAdd(cartStore().addPlu(plu.id, qty, price));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't add that item");
    }
  };

  const addHighlighted = (): void => {
    const plu = results[hi];
    if (plu === undefined) return;
    const qty = qtyBuf === '' ? 1 : Number(qtyBuf) || 1;
    if (plu.openPrice) setOpenPrice({ plu, qty });
    else addItem(plu, qty);
  };

  const changeQty = (delta: 1 | -1): void => {
    if (selectedLine === null) return;
    if (delta === -1 && selectedLine.qty <= 1) return;
    try {
      cartStore().setQty(selectedLine.lineId, selectedLine.qty + delta);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Couldn't change the quantity");
    }
  };

  const startVoid = (): void => {
    if (selectedLine !== null) onVoidLine?.(selectedLine.lineId);
  };

  const pay = (): void => {
    if (canPay) onPay();
  };

  const onPadKey = (k: string): void => {
    if (k === 'Enter') addHighlighted();
    else if (k === 'C') setQtyBuf('');
    else if (k === '⌫') setQtyBuf((b) => b.slice(0, -1));
    else if (/^\d+$/.test(k)) {
      setQtyBuf((b) => {
        const next = b === '' ? k.replace(/^0+/, '') : b + k;
        return next.length > MAX_QTY_DIGITS ? b : next;
      });
    }
  };

  const onResultKeys = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      setActive(hi + 1 < results.length ? hi + 1 : 0);
    } else if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      setActive(hi > 0 ? hi - 1 : results.length - 1);
    } else if (e.key === 'Enter' && results.length > 0) {
      e.preventDefault();
      addHighlighted();
    }
  };

  const onRootKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    const inSearch = target === searchRef.current;
    const inPad = target.closest('.dl-keypad') !== null;
    const idleSearch = !inSearch || query === '';
    switch (e.key) {
      case 'F9':
        e.preventDefault();
        pay();
        return;
      case 'F2':
        e.preventDefault();
        onTransactions();
        return;
      case 'F10':
        e.preventDefault();
        onReadings();
        return;
      case 'Escape':
        setQuery('');
        setQtyBuf('');
        setActive(0);
        setMessage('');
        if (sellable) focusSearch();
        return;
      default:
    }
    if (!sellable) return;
    if (e.key === '+' && idleSearch) {
      e.preventDefault();
      changeQty(1);
    } else if ((e.key === '-' || e.key === '−') && idleSearch) {
      e.preventDefault();
      changeQty(-1);
    } else if (e.key === '?' && idleSearch) {
      e.preventDefault();
      setHelpOpen(true);
    } else if (e.key === 'Delete' && idleSearch && !inPad) {
      e.preventDefault();
      startVoid();
    } else if (e.key.length === 1 && !inSearch && !inPad) {
      // Any printable key goes to the search, wherever focus is. Space still presses buttons.
      if (e.key === ' ' && target.tagName === 'BUTTON') return;
      e.preventDefault();
      focusSearch();
      setQueryRaw(query + e.key);
    }
  };

  const sorted = view.master.salesCategories
    .filter((c) => c.active)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const quoteLine = (id: string): CartView['quote']['lines'][number] | undefined =>
    view.quote.lines.find((l) => l.lineId === id);
  const pluOf = (id: string): Plu | undefined => view.master.plus.find((p) => p.id === id);
  const qtyOnLines = liveLines.length;

  return (
    <>
      <div className="sales" onKeyDown={onRootKeyDown}>
        <section className="sales__main" aria-label="Find items">
          {gate !== null && !gate.ok ? (
            <div className="sales__gate" role="alert">
              {gate.reason === 'z-pending' ? (
                <>
                  <h1 className="sales__gate-title">Close the business day first</h1>
                  <p>
                    Business day {gate.day} isn&apos;t closed — run the Z reading before selling.
                  </p>
                  <Button variant="primary" size="xl" onClick={onReadings}>
                    Run Z reading
                  </Button>
                </>
              ) : gate.reason === 'z-done' ? (
                <>
                  <h1 className="sales__gate-title">Today&apos;s Z reading is done</h1>
                  <p>{zDoneText(gate.cutoff)}</p>
                </>
              ) : (
                <>
                  <h1 className="sales__gate-title">The clock needs fixing</h1>
                  <p>
                    This device&apos;s clock is behind the last transaction ({gate.lastAt}). Ask a
                    supervisor to fix the date and time.
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="sales__search">
                <label className="sales__search-box">
                  <span className="sales__sr">Search items by code or name</span>
                  <span
                    className="sales__qty"
                    data-testid="qty-buffer"
                    aria-live="polite"
                    hidden={qtyBuf === ''}
                  >
                    {qtyBuf === '' ? '' : `${qtyBuf} ×`}
                  </span>
                  <input
                    ref={searchRef}
                    type="text"
                    role="combobox"
                    aria-expanded={results.length > 0}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={results.length > 0 ? `${ids}-opt-${hi}` : undefined}
                    className="sales__input"
                    placeholder="Search code or name — or type 3* for quantity"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={query}
                    disabled={startBlocked}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setQueryRaw(e.target.value)}
                    onKeyDown={onResultKeys}
                  />
                </label>
                <Button aria-label="Keys" onClick={() => setHelpOpen(true)}>
                  ?
                </Button>
              </div>
              <p className="sales__message" role="alert">
                {message}
              </p>
              {results.length > 0 ? (
                <ul
                  id={listId}
                  role="listbox"
                  aria-label="Matching items"
                  tabIndex={0}
                  aria-activedescendant={`${ids}-opt-${hi}`}
                  className="sales__results"
                  onKeyDown={onResultKeys}
                >
                  {results.map((p, i) => {
                    const price = category === undefined ? null : listPrice(p, category);
                    return (
                      <li
                        key={p.id}
                        id={`${ids}-opt-${i}`}
                        role="option"
                        aria-selected={i === hi}
                        className="sales__result"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setActive(i);
                          if (p.openPrice)
                            setOpenPrice({ plu: p, qty: qtyBuf === '' ? 1 : Number(qtyBuf) || 1 });
                          else addItem(p, qtyBuf === '' ? 1 : Number(qtyBuf) || 1);
                        }}
                      >
                        <span className="sales__code">{p.code}</span>
                        <span className="sales__name">{p.name}</span>
                        <span className="sales__price">
                          {price === null ? (
                            <span className="sales__muted">{p.openPrice ? 'Open price' : '—'}</span>
                          ) : (
                            <Money value={price} />
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <Keypad label="Keypad" keys={SALES_PAD} onKey={onPadKey} />
            </>
          )}
        </section>

        <aside
          className="sales__bill"
          data-open={billOpen}
          data-training={inTraining}
          aria-label="Current bill"
        >
          <button
            type="button"
            className="sales__sheet-toggle"
            aria-expanded={billOpen}
            aria-controls={billId}
            onClick={() => setBillOpen((o) => !o)}
          >
            {billOpen ? 'Hide bill' : 'Show bill'} · {qtyOnLines}{' '}
            {qtyOnLines === 1 ? 'line' : 'lines'}
          </button>
          <div id={billId} className="sales__bill-body">
            <div className="sales__bill-head">
              <div role="radiogroup" aria-label="Sales category" className="sales__segments">
                {sorted.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={c.id === view.cart.salesCategoryId}
                    className="sales__segment"
                    onClick={() => cartStore().setSalesCategory(c.id)}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              <div className="sales__diners" role="group" aria-label="Diners">
                <button
                  type="button"
                  className="sales__step"
                  aria-label="Fewer diners"
                  disabled={view.cart.diners <= 1}
                  onClick={() => cartStore().setDiners(view.cart.diners - 1)}
                >
                  −
                </button>
                <span className="sales__diners-count" aria-live="polite">
                  {view.cart.diners} {view.cart.diners === 1 ? 'diner' : 'diners'}
                </span>
                <button
                  type="button"
                  className="sales__step"
                  aria-label="More diners"
                  onClick={() => cartStore().setDiners(view.cart.diners + 1)}
                >
                  +
                </button>
              </div>
            </div>

            <ul role="list" aria-label="Bill" className="sales__lines">
              {lines.map((l) => {
                const q = quoteLine(l.lineId);
                const plu = pluOf(l.pluId);
                const name = plu?.name ?? l.pluId;
                if (l.voided === true) {
                  return (
                    <li key={l.lineId} className="sales__line sales__line--void">
                      <span className="sales__line-main">
                        <span className="sales__line-name">{name}</span>
                        <span className="sales__void-tag">VOID</span>
                      </span>
                    </li>
                  );
                }
                const selected = selectedLine?.lineId === l.lineId;
                return (
                  <li key={l.lineId} className="sales__line">
                    <button
                      type="button"
                      className="sales__line-btn"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => setSelectedId(l.lineId)}
                    >
                      <span className="sales__line-main">
                        <span className="sales__line-name">{name}</span>
                        {q !== undefined ? (
                          <span className="sales__line-sub">
                            {l.qty} × <Money value={q.unitPrice} />
                          </span>
                        ) : null}
                      </span>
                      {q !== undefined ? (
                        <Money value={q.gross} className="sales__line-amt" />
                      ) : null}
                    </button>
                  </li>
                );
              })}
              {lines.length === 0 ? <li className="sales__empty">No items yet</li> : null}
            </ul>

            <dl className="sales__totals">
              <TotalRow label="VATable sales" value={totals.vatableSales} />
              <TotalRow label="VAT-exempt sales" value={totals.vatExemptSales} />
              <TotalRow label="Zero-rated sales" value={totals.zeroRatedSales} />
              <TotalRow label="VAT" value={totals.vatAmount} />
              {totals.scDiscount > ZERO ? (
                <TotalRow label="Senior discount" value={totals.scDiscount} />
              ) : null}
              {totals.pwdDiscount > ZERO ? (
                <TotalRow label="PWD discount" value={totals.pwdDiscount} />
              ) : null}
              {totals.serviceCharge > ZERO ? (
                <TotalRow label="Service charge" value={totals.serviceCharge} />
              ) : null}
              {totals.serviceChargeVat > ZERO ? (
                <TotalRow label="VAT on service charge" value={totals.serviceChargeVat} />
              ) : null}
            </dl>
          </div>
          <div className="sales__due">
            <div className="sales__due-label">Amount due</div>
            <div className="sales__due-amount" data-testid="amount-due" aria-live="polite">
              <Money value={totals.totalDue} />
            </div>
            {selectedLine !== null && onVoidLine !== undefined ? (
              <Button variant="quiet" onClick={startVoid}>
                Void line
              </Button>
            ) : null}
            <Button
              variant="primary"
              size="xl"
              className="sales__pay"
              disabled={!canPay}
              onClick={pay}
            >
              Pay
            </Button>
          </div>
        </aside>
      </div>
      {helpOpen ? (
        <KeysDialog
          onClose={() => {
            setHelpOpen(false);
          }}
        />
      ) : null}
      {openPrice !== null ? (
        <OpenPriceDialog
          plu={openPrice.plu}
          onCancel={() => setOpenPrice(null)}
          onSubmit={(price) => {
            const { plu, qty } = openPrice;
            setOpenPrice(null);
            addItem(plu, qty, price);
          }}
        />
      ) : null}
    </>
  );
}

function TotalRow({ label, value }: { label: string; value: Centavos }): React.ReactElement {
  return (
    <div className="sales__total-row">
      <dt>{label}</dt>
      <dd>
        <Money value={value} />
      </dd>
    </div>
  );
}
