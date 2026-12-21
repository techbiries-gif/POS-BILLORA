import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleCarts, sampleMaster } from '@pos-base/core/testing';
import { centavos, formatPesos, quoteCart, type ScPwdDetails } from '@pos-base/core';
import { createTillDb } from '../../src/db/schema';
import { createCartStore, setCartStore, cartStore } from '../../src/sale/cartStore';
import { ScPwdDialog } from '../../src/screens/ScPwdDialog';

const pesos = (c: number): string => formatPesos(centavos(c), { peso: true });

let n = 0;
const useCartFixture = (which: 'noteOpen1000' | 'groupOpen1000'): void => {
  let i = 0;
  const master = sampleMaster();
  setCartStore(
    createCartStore({
      db: createTillDb(`scpwd-${++n}-${Math.random().toString(36).slice(2)}`),
      master: () => master,
      newId: () => `id-${++i}`,
    }),
  );
  const cart = sampleCarts()[which];
  cartStore().setSalesCategory(cart.salesCategoryId);
  cartStore().setDiners(cart.diners);
  for (const l of cart.lines) cartStore().addPlu(l.pluId, l.qty, l.openPrice);
};

const fill = async (holder: number, id: string, name: string): Promise<void> => {
  await userEvent.type(screen.getByLabelText(`ID no. holder ${String(holder)}`), id);
  await userEvent.type(screen.getByLabelText(`Name holder ${String(holder)}`), name);
};

describe('ScPwdDialog', () => {
  beforeEach(() => useCartFixture('noteOpen1000'));

  it('whole-bill SC on a P1,000.00 take-out bill previews due P714.28 and confirms into the cart', async () => {
    const onClose = vi.fn();
    const onChanged = vi.fn();
    render(<ScPwdDialog onClose={onClose} onChanged={onChanged} />);
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await fill(1, 'SC-12345', 'Juan dela Cruz');
    expect(screen.getByTestId('preview-due')).toHaveTextContent('₱714.28');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const view = cartStore().getView();
    expect(view?.scPwd?.holders[0]).toEqual({
      kind: 'SC',
      idNo: 'SC-12345',
      name: 'Juan dela Cruz',
    });
    expect(view?.quote.totals.totalDue).toBe(71428);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('group share of 4 diners with 1 SC shows the due core computes for that input', async () => {
    render(<ScPwdDialog onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Share of group' }));
    for (let i = 0; i < 3; i++)
      await userEvent.click(screen.getByRole('button', { name: 'More diners' }));
    expect(screen.getByTestId('diners')).toHaveTextContent('4');
    await fill(1, 'SC-1', 'Ana');
    const view = cartStore().getView();
    if (view === null) throw new Error('no cart');
    const details: ScPwdDetails = {
      holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Ana' }],
      coverage: { mode: 'per-head', diners: 4 },
    };
    const expected = quoteCart({ ...view.cart, diners: 4 }, view.master, details).totals;
    expect(screen.getByTestId('preview-due')).toHaveTextContent(pesos(expected.totalDue));
    expect(screen.getByTestId('sc-discount')).toHaveTextContent(pesos(expected.scDiscount));
    expect(screen.getByTestId('vat-removed')).toHaveTextContent(pesos(expected.scPwdVatRemoved));
    expect(screen.getByTestId('service-charge')).toHaveTextContent(pesos(expected.serviceCharge));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(cartStore().getView()?.cart.diners).toBe(4);
    expect(cartStore().getView()?.quote.totals.totalDue).toBe(expected.totalDue);
  });

  it('Confirm stays disabled while any holder is missing an ID no. or a name', async () => {
    render(<ScPwdDialog onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Share of group' }));
    await userEvent.click(screen.getByRole('button', { name: 'More diners' }));
    await fill(1, 'SC-1', 'Ana');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Add holder' }));
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('ID no. holder 2'), 'PWD-9');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Name holder 2'), 'Ben');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled();
  });

  it('cannot add more holders than diners, and whole-bill allows only one', async () => {
    render(<ScPwdDialog onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Add holder' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Share of group' }));
    expect(screen.getByTestId('diners')).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'Add holder' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'More diners' }));
    const add = screen.getByRole('button', { name: 'Add holder' });
    expect(add).toBeEnabled();
    await userEvent.click(add);
    expect(
      within(screen.getByRole('list', { name: 'Holders' })).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(add).toBeDisabled();
  });

  it('Remove SC/PWD clears the discount', async () => {
    cartStore().setScPwd({
      holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Ana' }],
      coverage: { mode: 'whole-bill' },
    });
    const onChanged = vi.fn();
    render(<ScPwdDialog onClose={vi.fn()} onChanged={onChanged} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove SC/PWD' }));
    expect(cartStore().getView()?.scPwd).toBeNull();
    expect(cartStore().getView()?.quote.totals.totalDue).toBe(100000);
    expect(onChanged).toHaveBeenCalled();
  });
});

describe('ScPwdDialog on the sample group bill', () => {
  beforeEach(() => useCartFixture('groupOpen1000'));
  it('starts the diners stepper from the cart and previews the 1 PWD share from core', async () => {
    render(<ScPwdDialog onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Share of group' }));
    expect(screen.getByTestId('diners')).toHaveTextContent('4');
    await userEvent.click(screen.getByRole('radio', { name: 'PWD' }));
    await fill(1, 'PWD-7', 'Rosa');
    const view = cartStore().getView();
    if (view === null) throw new Error('no cart');
    const expected = quoteCart(view.cart, view.master, {
      holders: [{ kind: 'PWD', idNo: 'PWD-7', name: 'Rosa' }],
      coverage: { mode: 'per-head', diners: 4 },
    }).totals;
    expect(screen.getByTestId('pwd-discount')).toHaveTextContent(pesos(expected.pwdDiscount));
    expect(screen.getByTestId('preview-due')).toHaveTextContent(pesos(expected.totalDue));
    expect(expected.totalDue).toBe(92857); // sampleCarts() documented value
  });
});
