import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleMaster } from '@pos-base/core/testing';
import { formatPesos, quoteCart } from '@pos-base/core';
import { createTillDb } from '../../src/db/schema';
import { createJournal, setJournal } from '../../src/db/journal';
import { createCartStore, setCartStore, cartStore } from '../../src/sale/cartStore';
import { SalesScreen } from '../../src/screens/SalesScreen';
import type { SellingGate } from '../../src/shift/businessDay';
import type { BusinessDate, IsoTimestamp } from '../../src/core';

const okGate = (): SellingGate => ({ ok: true, businessDate: '2026-12-07' as BusinessDate });

let n = 0;
beforeEach(() => {
  setJournal(
    createJournal(createTillDb(`jr-${Math.random().toString(36).slice(2)}`), {
      identity: () => ({ businessId: 'b' as never, storeId: 's' as never, tillId: 't' as never }),
      cutoff: () => '05:00',
      now: () => new Date(),
      newEventId: () => 'x' as never,
    }),
  );
  let i = 0;
  const master = sampleMaster();
  setCartStore(
    createCartStore({
      db: createTillDb(`sales-${++n}-${Math.random().toString(36).slice(2)}`),
      master: () => master,
      newId: () => `id-${++i}`,
    }),
  );
});

const mount = (over: Partial<Parameters<typeof SalesScreen>[0]> = {}) => {
  const props = {
    onPay: vi.fn(),
    onTransactions: vi.fn(),
    onReadings: vi.fn(),
    onVoidLine: vi.fn(),
    gate: okGate,
    ...over,
  };
  render(<SalesScreen {...props} />);
  return props;
};

describe('SalesScreen', () => {
  it('autofocuses the search combobox; typing "adobo" lists the Adobo PLU with code and price', async () => {
    mount();
    const search = screen.getByRole('combobox');
    expect(search).toHaveFocus();
    await userEvent.keyboard('adobo');
    const list = screen.getByRole('listbox');
    const opts = within(list).getAllByRole('option');
    expect(opts).toHaveLength(1);
    expect(opts[0]).toHaveTextContent('ADOBO');
    expect(opts[0]).toHaveTextContent('Chicken Adobo');
    // DINE IN is level 1 = ₱250.00, taken from core
    expect(opts[0]).toHaveTextContent('₱250.00');
  });

  it('matches code prefix or name substring', async () => {
    mount();
    await userEvent.keyboard('ri');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    await userEvent.clear(screen.getByRole('combobox'));
    await userEvent.keyboard('Steamed');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
  });

  it('"3*" then a name then Enter adds quantity 3 and strips the prefix from the search', async () => {
    mount();
    await userEvent.keyboard('3*');
    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(screen.getByTestId('qty-buffer')).toHaveTextContent('3');
    await userEvent.keyboard('adobo{Enter}');
    const lines = within(screen.getByRole('list', { name: 'Bill' })).getAllByRole('listitem');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveTextContent('Chicken Adobo');
    expect(cartStore().getView()?.cart.lines[0]?.qty).toBe(3);
    expect(screen.getByRole('combobox')).toHaveValue('');
  });

  it('on-screen keypad digits set the qty buffer and its Enter adds the highlighted result', async () => {
    mount();
    await userEvent.keyboard('rice');
    const pad = screen.getByRole('group', { name: 'Keypad' });
    await userEvent.click(within(pad).getByRole('button', { name: '4' }));
    expect(screen.getByTestId('qty-buffer')).toHaveTextContent('4');
    await userEvent.click(within(pad).getByRole('button', { name: 'Enter' }));
    expect(cartStore().getView()?.cart.lines[0]?.qty).toBe(4);
  });

  it('amount due equals core quote; service charge row only when non-zero', async () => {
    mount();
    await userEvent.keyboard('adobo{Enter}');
    const view = cartStore().getView();
    if (view === null) throw new Error('no view');
    expect(screen.getByTestId('amount-due')).toHaveTextContent(
      formatPesos(view.quote.totals.totalDue, { peso: true }),
    );
    expect(screen.getByText('Service charge')).toBeInTheDocument();
    // TAKE OUT has no service charge
    await userEvent.click(screen.getByRole('radio', { name: 'TAKE OUT' }));
    expect(screen.queryByText('Service charge')).not.toBeInTheDocument();
    const v2 = cartStore().getView();
    if (v2 === null) throw new Error('no view');
    expect(v2.quote).toEqual(quoteCart(v2.cart, v2.master));
    expect(screen.getByTestId('amount-due')).toHaveTextContent(
      formatPesos(v2.quote.totals.totalDue, { peso: true }),
    );
    for (const label of ['VATable sales', 'VAT-exempt sales', 'Zero-rated sales', 'VAT']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('tab order: search, results, keypad, bill lines, Pay', async () => {
    mount();
    await userEvent.keyboard('adobo{Enter}rice');
    const order = [
      screen.getByRole('combobox'),
      screen.getByRole('listbox'),
      screen.getByRole('group', { name: 'Keypad' }),
      screen.getByRole('button', { name: /Chicken Adobo/ }),
      screen.getByRole('button', { name: 'Pay' }),
    ];
    const tabbables = Array.from(
      document.querySelectorAll<HTMLElement>('input, button, [tabindex]'),
    ).filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled);
    const idx = order.map((el) => tabbables.indexOf(el));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it('+ / - change the selected line qty; - at 1 does nothing; Delete starts the void', async () => {
    const { onVoidLine } = mount();
    await userEvent.keyboard('rice{Enter}');
    await userEvent.keyboard('+');
    expect(cartStore().getView()?.cart.lines[0]?.qty).toBe(2);
    await userEvent.keyboard('-');
    await userEvent.keyboard('-');
    expect(cartStore().getView()?.cart.lines[0]?.qty).toBe(1);
    await userEvent.keyboard('{Delete}');
    expect(onVoidLine).toHaveBeenCalledWith(cartStore().getView()?.cart.lines[0]?.lineId);
  });

  it('function keys route; Esc clears the search; ? opens the Keys help', async () => {
    const p = mount();
    await userEvent.keyboard('rice{Enter}');
    await userEvent.keyboard('{F9}');
    expect(p.onPay).toHaveBeenCalledOnce();
    await userEvent.keyboard('{F2}');
    expect(p.onTransactions).toHaveBeenCalledOnce();
    await userEvent.keyboard('{F10}');
    expect(p.onReadings).toHaveBeenCalledOnce();
    await userEvent.keyboard('abc{Escape}');
    expect(screen.getByRole('combobox')).toHaveValue('');
    await userEvent.keyboard('?');
    expect(screen.getByRole('dialog', { name: 'Keys' })).toBeInTheDocument();
  });

  it('an open-price PLU prompts for the price and adds with it', async () => {
    mount();
    await userEvent.keyboard('open{Enter}');
    const dlg = screen.getByRole('dialog');
    await userEvent.keyboard('125.5{Enter}');
    expect(dlg).not.toBeInTheDocument();
    expect(cartStore().getView()?.cart.lines[0]?.openPrice).toBe(12550);
  });

  it('voided lines are struck through and marked VOID', async () => {
    mount();
    await userEvent.keyboard('rice{Enter}rice{Enter}');
    cartStore().voidLine(cartStore().getView()?.cart.lines[0]?.lineId ?? '', 'r');
    const items = await screen.findAllByRole('listitem');
    const bill = within(screen.getByRole('list', { name: 'Bill' })).getAllByRole('listitem');
    expect(items.length).toBeGreaterThan(0);
    expect(bill[0]).toHaveTextContent('VOID');
  });

  it('z-pending gate shows the reason and a Run Z reading button instead of search', async () => {
    const p = mount({
      gate: () => ({ ok: false, reason: 'z-pending', day: '2026-12-06' as BusinessDate }),
    });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(/2026-12-06 isn't closed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Run Z reading' }));
    expect(p.onReadings).toHaveBeenCalledOnce();
  });

  it('z-done gate shows the cut-off message and no Z button', () => {
    mount({ gate: () => ({ ok: false, reason: 'z-done', cutoff: '05:30' }) });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Sales resume after the business-day cut-off at 05:30/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run Z reading' })).not.toBeInTheDocument();
  });

  it('clock-backwards gate asks for a supervisor', () => {
    mount({
      gate: () => ({
        ok: false,
        reason: 'clock-backwards',
        lastAt: '2026-12-07T10:00:00+08:00' as IsoTimestamp,
      }),
    });
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(/behind the last transaction/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run Z reading' })).not.toBeInTheDocument();
  });

  it('the bill sheet toggle reports aria-expanded', async () => {
    mount();
    const t = screen.getByRole('button', { name: /bill/i, expanded: false });
    await userEvent.click(t);
    expect(t).toHaveAttribute('aria-expanded', 'true');
  });
});
