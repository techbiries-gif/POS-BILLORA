import { useId, useMemo, useState } from 'react';
import {
  CoreError,
  formatPesos,
  quoteCart,
  type Centavos,
  type InvoiceTotals,
  type ScPwdDetails,
  type ScPwdHolder,
} from '../core';
import { useCart, cartStore } from '../sale/cartStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import './scPwd.css';

export interface ScPwdDialogProps {
  onClose: () => void;
  /**
   * Called after Confirm or Remove changed the discount. The payment screen uses it to clear payments
   * already added, because the amount due just changed.
   */
  onChanged?: () => void;
}

interface HolderDraft {
  key: number;
  kind: 'SC' | 'PWD';
  idNo: string;
  name: string;
  tin: string;
}

type Mode = 'whole-bill' | 'per-head';

const money = (c: Centavos): string => formatPesos(c, { peso: true });

const toDraft = (h: ScPwdHolder, key: number): HolderDraft => ({
  key,
  kind: h.kind,
  idNo: h.idNo,
  name: h.name,
  tin: h.tin ?? '',
});

const toHolder = (d: HolderDraft): ScPwdHolder => ({
  kind: d.kind,
  idNo: d.idNo.trim(),
  name: d.name.trim(),
  ...(d.tin.trim() === '' ? {} : { tin: d.tin.trim() }),
});

type Preview = { before: InvoiceTotals; after: InvoiceTotals } | 'invalid' | 'incomplete';

/**
 * SC/PWD discount entry. Every number shown comes from core's `quoteCart` run on the draft; the dialog never
 * calculates money itself.
 *
 * Diners: the cart's `diners` (sales screen) is the single source of truth. This dialog starts from it, lets the
 * cashier change it for a group share, and writes it back with `cartStore().setDiners` only on Confirm.
 */
export function ScPwdDialog({ onClose, onChanged }: ScPwdDialogProps): React.ReactElement | null {
  const view = useCart();
  const idBase = useId();
  const applied = view?.scPwd ?? null;
  const [mode, setMode] = useState<Mode>(applied?.coverage.mode ?? 'whole-bill');
  const [diners, setDiners] = useState<number>(
    applied?.coverage.mode === 'per-head' ? applied.coverage.diners : (view?.cart.diners ?? 1),
  );
  const [nextKey, setNextKey] = useState<number>((applied?.holders.length ?? 0) + 1);
  const [holders, setHolders] = useState<HolderDraft[]>(() =>
    applied !== null && applied.holders.length > 0
      ? applied.holders.map((h, i) => toDraft(h, i))
      : [{ key: 0, kind: 'SC', idNo: '', name: '', tin: '' }],
  );

  const maxHolders = mode === 'whole-bill' ? 1 : diners;
  const complete = holders.every((h) => h.idNo.trim() !== '' && h.name.trim() !== '');

  const draft: ScPwdDetails = useMemo(
    () => ({
      holders: holders.slice(0, maxHolders).map(toHolder),
      coverage: mode === 'whole-bill' ? { mode: 'whole-bill' } : { mode: 'per-head', diners },
    }),
    [holders, maxHolders, mode, diners],
  );

  // Before: the bill with no SC/PWD. After: the same bill with this draft. Both from core.
  const preview = useMemo((): Preview => {
    if (view === null || !complete) return 'incomplete';
    try {
      return {
        before: quoteCart(view.cart, view.master).totals,
        after: quoteCart(view.cart, view.master, draft).totals,
      };
    } catch (err) {
      if (err instanceof CoreError) return 'invalid';
      throw err;
    }
  }, [view, complete, draft]);

  if (view === null) return null;

  const update = (key: number, patch: Partial<HolderDraft>): void =>
    setHolders((hs) => hs.map((h) => (h.key === key ? { ...h, ...patch } : h)));

  const changeMode = (m: Mode): void => {
    setMode(m);
    if (m === 'whole-bill') setHolders((hs) => hs.slice(0, 1));
  };

  const changeDiners = (n: number): void => {
    if (n < 1) return;
    setDiners(n);
    setHolders((hs) => hs.slice(0, n));
  };

  const addHolder = (): void => {
    setHolders((hs) => [...hs, { key: nextKey, kind: 'SC', idNo: '', name: '', tin: '' }]);
    setNextKey(nextKey + 1);
  };

  const confirm = (): void => {
    if (typeof preview !== 'object') return;
    if (mode === 'per-head' && diners !== view.cart.diners) cartStore().setDiners(diners);
    cartStore().setScPwd(draft);
    onChanged?.();
    onClose();
  };

  const remove = (): void => {
    cartStore().setScPwd(null);
    onChanged?.();
    onClose();
  };

  const row = (
    label: string,
    before: Centavos,
    after: Centavos,
    testid: string,
  ): React.ReactElement => (
    <tr>
      <th scope="row">{label}</th>
      <td className="scpwd__num">{money(before)}</td>
      <td className="scpwd__num" data-testid={testid}>
        {money(after)}
      </td>
    </tr>
  );

  return (
    <Dialog title="Senior / PWD discount" onClose={onClose}>
      <div className="scpwd">
        <div className="scpwd__form">
          <fieldset className="scpwd__cards">
            <legend>Who does it cover?</legend>
            <label className={`scpwd__card${mode === 'whole-bill' ? ' scpwd__card--on' : ''}`}>
              <input
                type="radio"
                name={`${idBase}-mode`}
                checked={mode === 'whole-bill'}
                onChange={() => changeMode('whole-bill')}
              />
              <span>Whole bill (solo diner)</span>
            </label>
            <label className={`scpwd__card${mode === 'per-head' ? ' scpwd__card--on' : ''}`}>
              <input
                type="radio"
                name={`${idBase}-mode`}
                checked={mode === 'per-head'}
                onChange={() => changeMode('per-head')}
              />
              <span>Share of group</span>
            </label>
          </fieldset>

          {mode === 'per-head' ? (
            <div className="scpwd__diners" role="group" aria-label="Diners">
              <span>Diners</span>
              <Button
                aria-label="Fewer diners"
                onClick={() => changeDiners(diners - 1)}
                disabled={diners <= 1}
              >
                −
              </Button>
              <span className="scpwd__count" data-testid="diners">
                {diners}
              </span>
              <Button aria-label="More diners" onClick={() => changeDiners(diners + 1)}>
                +
              </Button>
            </div>
          ) : null}

          <ul className="scpwd__holders" aria-label="Holders">
            {holders.map((h, i) => (
              <li key={h.key} className="scpwd__holder">
                <div
                  className="scpwd__kind"
                  role="radiogroup"
                  aria-label={`Holder ${String(i + 1)} type`}
                >
                  {(['SC', 'PWD'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={h.kind === k}
                      className={`scpwd__seg${h.kind === k ? ' scpwd__seg--on' : ''}`}
                      onClick={() => update(h.key, { kind: k })}
                    >
                      {k}
                    </button>
                  ))}
                </div>
                <label className="scpwd__field">
                  <span>ID no.</span>
                  <input
                    value={h.idNo}
                    autoComplete="off"
                    aria-label={`ID no. holder ${String(i + 1)}`}
                    onChange={(e) => update(h.key, { idNo: e.target.value })}
                  />
                </label>
                <label className="scpwd__field">
                  <span>Name</span>
                  <input
                    value={h.name}
                    autoComplete="off"
                    aria-label={`Name holder ${String(i + 1)}`}
                    onChange={(e) => update(h.key, { name: e.target.value })}
                  />
                </label>
                <label className="scpwd__field">
                  <span>TIN (optional)</span>
                  <input
                    value={h.tin}
                    autoComplete="off"
                    aria-label={`TIN holder ${String(i + 1)}`}
                    onChange={(e) => update(h.key, { tin: e.target.value })}
                  />
                </label>
                {holders.length > 1 ? (
                  <Button
                    variant="quiet"
                    aria-label={`Remove holder ${String(i + 1)}`}
                    onClick={() => setHolders((hs) => hs.filter((x) => x.key !== h.key))}
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <Button onClick={addHolder} disabled={holders.length >= maxHolders}>
            Add holder
          </Button>
        </div>

        <section className="scpwd__preview" aria-label="Preview">
          <h3 className="scpwd__preview-title">Amount due</h3>
          {typeof preview === 'object' ? (
            <table className="scpwd__table">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="scpwd__sr">Line</span>
                  </th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                </tr>
              </thead>
              <tbody>
                {row(
                  'Senior discount',
                  preview.before.scDiscount,
                  preview.after.scDiscount,
                  'sc-discount',
                )}
                {row(
                  'PWD discount',
                  preview.before.pwdDiscount,
                  preview.after.pwdDiscount,
                  'pwd-discount',
                )}
                {row(
                  'VAT removed',
                  preview.before.scPwdVatRemoved,
                  preview.after.scPwdVatRemoved,
                  'vat-removed',
                )}
                {row(
                  'Service charge',
                  preview.before.serviceCharge,
                  preview.after.serviceCharge,
                  'service-charge',
                )}
                {row(
                  'VAT on service charge',
                  preview.before.serviceChargeVat,
                  preview.after.serviceChargeVat,
                  'service-charge-vat',
                )}
                {row('Amount due', preview.before.totalDue, preview.after.totalDue, 'preview-due')}
              </tbody>
            </table>
          ) : (
            <p className="scpwd__hint" role="status">
              {preview === 'invalid'
                ? 'Check the holder details'
                : 'Enter an ID no. and name for each holder to see the new amount due.'}
            </p>
          )}
        </section>
      </div>

      <div className="scpwd__actions">
        {applied !== null ? (
          <Button variant="danger" onClick={remove}>
            Remove SC/PWD
          </Button>
        ) : null}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={typeof preview !== 'object'} onClick={confirm}>
          Confirm
        </Button>
      </div>
    </Dialog>
  );
}
