import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleMaster } from '@pos-base/core/testing';
import {
  centavos,
  type BusinessId,
  type EventId,
  type Invoice,
  type JournalEvent,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, setJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { createCartStore } from '../../src/sale/cartStore';
import { completeSale } from '../../src/sale/completeSale';
import { VoidRefused, type voidSale } from '../../src/sale/voidSale';
import { TransactionsScreen } from '../../src/screens/TransactionsScreen';

const ana = 'user-1001' as UserId;
const master = sampleMaster();
let db: TillDb;
let journal: Journal;

const sell = async (cart: ReturnType<typeof createCartStore>): Promise<Invoice> => {
  cart.addPlu('plu-adobo', 1);
  return completeSale([{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(50000) }], {
    journal,
    cart,
    actorId: ana,
    printEvent: () => Promise.resolve('printed'),
    gate: () => ({ ok: true, businessDate: '2026-12-07' as never }),
  });
};

beforeEach(async () => {
  vi.useRealTimers();
  db = createTillDb(`txn-${uuidv7()}`);
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date(),
    newEventId: () => uuidv7() as EventId,
  });
  await journal.load();
  setJournal(journal);
});

const load = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

describe('TransactionsScreen', () => {
  it('lists this till documents newest first, searches by number, shows detail', async () => {
    let i = 0;
    const cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
    await sell(cart);
    await sell(cart);
    await sell(cart);
    render(
      <TransactionsScreen onBack={vi.fn()} actorId={ana} load={load} online master={master} />,
    );

    const list = await screen.findAllByRole('button', { name: /000000000\d/ });
    expect(list).toHaveLength(3);
    expect(list[0]).toHaveTextContent('0000000003');

    await userEvent.type(screen.getByLabelText('Document no.'), '2');
    const filtered = screen.getAllByRole('button', { name: /000000000\d/ });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toHaveTextContent('0000000002');

    await userEvent.click(filtered[0] as HTMLElement);
    const detail = screen.getByRole('region', { name: 'Invoice detail' });
    expect(within(detail).getByText('Invoice 0000000002')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Void sale' })).toBeEnabled();
  });

  it('voids through the reason picker; refusal text is shown', async () => {
    let i = 0;
    const cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
    await sell(cart);
    const run = vi
      .fn<typeof voidSale>()
      .mockRejectedValueOnce(
        new VoidRefused('VOID_AFTER_Z', "The day's Z reading is done — use refund instead"),
      );
    render(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={load}
        online
        master={master}
        void={run}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /0000000001/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Void sale' }));
    const dialog = screen.getByRole('dialog', { name: 'Void sale' });
    expect(within(dialog).getByRole('button', { name: 'Confirm void' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Customer changed order' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm void' }));
    expect(run).toHaveBeenCalledWith(expect.any(String), 'void-customer-changed', { actorId: ana });
    expect(await within(dialog).findByText(/use refund instead/)).toBeInTheDocument();
  });

  it('another till lookup: offline shows the offline message; online asks the hub', async () => {
    const lookup = vi.fn(() => Promise.resolve(null));
    const { rerender } = render(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={load}
        online={false}
        lookup={lookup}
        master={master}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(screen.getByText("Only this till's invoices are available offline")).toBeInTheDocument();
    expect(lookup).not.toHaveBeenCalled();

    rerender(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={load}
        online
        lookup={lookup}
        master={master}
      />,
    );
    await userEvent.type(screen.getByLabelText('Till'), 'till-2');
    await userEvent.type(screen.getByLabelText('Invoice no.'), '0000000007');
    await userEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(lookup).toHaveBeenCalledWith('till-2', '0000000007');
    expect(await screen.findByText('No invoice found')).toBeInTheDocument();
  });
  it('a found invoice of another till replaces the selected local invoice in the detail', async () => {
    let i = 0;
    const cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
    await sell(cart);
    const mine = (await load()).find((e) => e.type === 'sale.completed');
    if (mine === undefined || mine.type !== 'sale.completed') throw new Error('no sale');
    const foreign: JournalEvent = {
      ...mine,
      tillId: 'till-2' as TillId,
      payload: {
        ...mine.payload,
        invoice: { ...mine.payload.invoice, id: 'inv-foreign' as never, documentNo: '0000000042' },
      },
    };
    const lookup = vi.fn(() => Promise.resolve({ sale: foreign, adjustments: [] }));
    render(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={load}
        online
        master={master}
        lookup={lookup as never}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /0000000001/ }));
    const detail = screen.getByRole('region', { name: 'Invoice detail' });
    expect(within(detail).getByText('Invoice 0000000001')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Till'), 'till-2');
    await userEvent.type(screen.getByLabelText('Invoice no.'), '0000000042');
    await userEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await within(detail).findByText('Invoice 0000000042')).toBeInTheDocument();
    expect(within(detail).queryByText('Invoice 0000000001')).not.toBeInTheDocument();
  });
});
