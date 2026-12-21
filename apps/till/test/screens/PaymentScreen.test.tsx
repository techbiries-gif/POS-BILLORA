import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleMaster } from '@pos-base/core/testing';
import { centavos, formatPesos, type Invoice, type Payment, type UserId } from '../../src/core';
import { createTillDb } from '../../src/db/schema';
import { createJournal, setJournal } from '../../src/db/journal';
import { createCartStore, setCartStore, cartStore } from '../../src/sale/cartStore';
import { PaymentScreen } from '../../src/screens/PaymentScreen';
import { UnprintedBanner } from '../../src/screens/UnprintedBanner';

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
      db: createTillDb(`pay-${++n}-${Math.random().toString(36).slice(2)}`),
      master: () => master,
      newId: () => `id-${++i}`,
    }),
  );
  cartStore().setSalesCategory('cat-take-out');
  cartStore().addPlu('plu-open', 1, centavos(89285));
});

const fakeInvoice = (change: number): Invoice =>
  ({ documentNo: '0000000123', change: centavos(change), training: false }) as Invoice;

describe('PaymentScreen', () => {
  it('shows due, breakdown rows, and change after a P1,000.00 cash sale', async () => {
    const complete = vi.fn<(payments: Payment[]) => Promise<Invoice>>(() =>
      Promise.resolve(fakeInvoice(10715)),
    );
    render(<PaymentScreen onBack={vi.fn()} onDone={vi.fn()} complete={complete} />);
    expect(screen.getByTestId('amount-due')).toHaveTextContent('₱892.85');
    const breakdown = screen.getByLabelText('Breakdown');
    expect(within(breakdown).getByText('VATable sales')).toBeInTheDocument();
    expect(within(breakdown).getByText('Zero-rated sales')).toBeInTheDocument();
    expect(within(breakdown).getByText('Service charge')).toBeInTheDocument();

    const quick = screen.getByRole('group', { name: 'Quick cash amounts' });
    await userEvent.click(
      within(quick).getByRole('button', { name: formatPesos(centavos(100000), { peso: true }) }),
    );
    expect(screen.getByTestId('remaining')).toHaveTextContent('₱0.00');
    await userEvent.click(screen.getByRole('button', { name: 'Complete sale' }));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]?.[0]?.[0]?.amount).toBe(100000);
    expect(await screen.findByTestId('change')).toHaveTextContent('₱107.15');
    expect(screen.getByText('0000000123')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toHaveFocus();
  });

  it('a card payment with no reference is rejected', async () => {
    const complete = vi.fn();
    render(<PaymentScreen onBack={vi.fn()} complete={complete} />);
    await userEvent.click(screen.getByRole('button', { name: 'Card' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/needs a reference/i);
    expect(screen.getByTestId('remaining')).toHaveTextContent('₱892.85');
    await userEvent.type(screen.getByLabelText('Reference'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    expect(screen.getByTestId('remaining')).toHaveTextContent('₱0.00');
  });

  it('a payment can be removed before completing', async () => {
    render(<PaymentScreen onBack={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add payment' })); // cash, exact
    expect(screen.getByTestId('remaining')).toHaveTextContent('₱0.00');
    await userEvent.click(screen.getByRole('button', { name: /Remove/ }));
    expect(screen.getByTestId('remaining')).toHaveTextContent('₱892.85');
  });
});

describe('UnprintedBanner', () => {
  it('lists an unprinted sale and prints the original on "Print now"', async () => {
    const sale = {
      eventId: 'e1',
      seq: 1,
      type: 'sale.completed',
      payload: { invoice: { documentNo: '0000000123' } },
    };
    setJournal(
      createJournal(createTillDb(`ban-${Math.random().toString(36).slice(2)}`), {
        identity: () => ({ businessId: 'b' as never, storeId: 's' as never, tillId: 't' as never }),
        cutoff: () => '05:00',
        now: () => new Date(),
        newEventId: () => 'x' as never,
      }),
    );
    const print = vi.fn(() => Promise.resolve('printed'));
    render(
      <UnprintedBanner
        actorId={'user-1001' as UserId}
        print={print}
        load={() => Promise.resolve([sale] as never)}
      />,
    );
    expect(await screen.findByText(/Invoice 0000000123 saved — not printed\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Print now' }));
    expect(print).toHaveBeenCalledWith(sale, { reprint: false, actorId: 'user-1001' });
  });
});
