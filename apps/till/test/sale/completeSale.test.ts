import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import {
  centavos,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type JournalEvent,
  type Payment,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { createCartStore, type CartStore } from '../../src/sale/cartStore';
import { completeSale, SaleRefused, type CompleteSaleDeps } from '../../src/sale/completeSale';
import { findUnprinted } from '../../src/sale/unprinted';

const ana = 'user-1001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const master = sampleMaster();
const cash = (n: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(n),
});

type PrintCall = [JournalEvent, { kickDrawer?: boolean; reprint?: boolean } | undefined];

let db: TillDb;
let journal: Journal;
let cart: CartStore;
let printCalls: PrintCall[];

const mkJournal = (): Journal =>
  createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => NOW,
    newEventId: () => uuidv7() as EventId,
  });

const deps = (over: Partial<CompleteSaleDeps> = {}): CompleteSaleDeps => ({
  journal,
  cart,
  actorId: ana,
  now: () => NOW,
  gate: () => ({ ok: true, businessDate: '2026-12-07' as BusinessDate }),
  printEvent: (e, o) => {
    printCalls.push([e, o]);
    return Promise.resolve('printed');
  },
  ...over,
});

const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  db = createTillDb(`sale-${uuidv7()}`);
  clearBlockingError();
  printCalls = [];
  journal = mkJournal();
  await journal.load();
  let i = 0;
  cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
});

describe('completeSale', () => {
  it('TAKE OUT open item P892.85 paid with P1,000.00 cash gives P107.15 change', async () => {
    cart.setSalesCategory('cat-take-out');
    cart.addPlu('plu-open', 1, centavos(89285));
    const invoice = await completeSale([cash(100000)], deps());
    expect(invoice.totals.totalDue).toBe(89285);
    expect(invoice.change).toBe(10715);
    expect(invoice.documentNo).toBe('0000000001');
    expect(cart.getView()?.cart.lines).toHaveLength(0); // draft cleared
    expect(printCalls).toHaveLength(1);
    expect(printCalls[0]?.[0].type).toBe('sale.completed');
    expect(printCalls[0]?.[1]?.kickDrawer).toBe(true);
  });

  it('DINE IN ADOBO x2 + RICE x2 is due P659.99 (service charge carries VAT)', async () => {
    cart.addPlu('plu-adobo', 2);
    cart.addPlu('plu-rice', 2);
    const invoice = await completeSale([cash(70000)], deps());
    expect(invoice.totals.totalDue).toBe(65999);
    expect(invoice.change).toBe(4001);
  });

  it('invoice date and time match the journal envelope exactly', async () => {
    cart.addPlu('plu-adobo');
    const invoice = await completeSale([cash(30000)], deps());
    const [e] = await rows();
    expect(e?.occurredAt).toBe(invoice.issuedAt);
    expect(e?.businessDate).toBe(invoice.businessDate);
    expect(invoice.cashierId).toBe(ana);
  });

  it('card: no drawer kick; empty reference is refused and nothing is written', async () => {
    cart.addPlu('plu-adobo');
    const due = cart.getView()?.quote.totals.totalDue ?? centavos(0);
    const card = (reference?: string): Payment => ({
      tenderTypeId: 'tender-card',
      kind: 'card',
      amount: due,
      ...(reference === undefined ? {} : { reference }),
    });
    await expect(completeSale([card('  ')], deps())).rejects.toBeInstanceOf(SaleRefused);
    expect(await rows()).toHaveLength(0);
    expect(cart.getView()?.cart.lines).toHaveLength(1);
    await completeSale([card('123456')], deps());
    expect(printCalls[0]?.[1]?.kickDrawer).toBe(false);
  });

  it('refuses a short payment and a blocked selling gate', async () => {
    cart.addPlu('plu-adobo');
    await expect(completeSale([cash(100)], deps())).rejects.toBeInstanceOf(SaleRefused);
    await expect(
      completeSale(
        [cash(30000)],
        deps({
          gate: () => ({ ok: false, reason: 'z-pending', day: '2026-12-06' as BusinessDate }),
        }),
      ),
    ).rejects.toBeInstanceOf(SaleRefused);
    expect(await rows()).toHaveLength(0);
  });

  it('refuses a sale after the Z with the configured cut-off in the text', async () => {
    cart.addPlu('plu-adobo');
    await expect(
      completeSale(
        [cash(30000)],
        deps({ gate: () => ({ ok: false, reason: 'z-done', cutoff: '05:30' }) }),
      ),
    ).rejects.toMatchObject({
      code: 'NOT_SELLABLE',
      message: "Today's Z reading is done. Sales resume after the business-day cut-off at 05:30.",
    });
    expect(await rows()).toHaveLength(0);
  });

  it('training mode: T- series, no drawer kick', async () => {
    const ben = 'user-2001' as UserId;
    await journal.appendEvents([
      { type: 'training.started', actorId: ben, payload: () => ({ supervisorId: ben }) },
    ]);
    cart.addPlu('plu-adobo');
    const invoice = await completeSale([cash(30000)], deps());
    expect(invoice.training).toBe(true);
    expect(invoice.documentNo.startsWith('T')).toBe(true);
    expect(printCalls[0]?.[1]?.kickDrawer).toBe(false);
  });

  it('a print failure never rolls back the sale', async () => {
    cart.addPlu('plu-adobo');
    const tried = vi.fn();
    const invoice = await completeSale(
      [cash(30000)],
      deps({
        printEvent: () => {
          tried();
          return Promise.reject(new Error('printer on fire'));
        },
      }),
    );
    await vi.waitFor(() => expect(tried).toHaveBeenCalled());
    expect((await rows()).filter((e) => e.type === 'sale.completed')).toHaveLength(1);
    expect(invoice.documentNo).toBe('0000000001');
  });

  it('crash after the journal write and before printing: reload lists the sale as unprinted, serial unchanged', async () => {
    cart.addPlu('plu-adobo');
    // the print never happens (process died right after appendEvents resolved)
    const invoice = await completeSale(
      [cash(30000)],
      deps({ printEvent: () => new Promise(() => undefined) }),
    );

    const reloaded = mkJournal();
    const state = await reloaded.load();
    expect(state.nextSerial.invoice).toBe(2);
    const unprinted = findUnprinted(await rows());
    expect(unprinted).toHaveLength(1);
    expect(unprinted[0]?.documentNo).toBe(invoice.documentNo);
    expect(unprinted[0]?.reprint).toBe(false);
    expect((await rows()).filter((e) => e.type === 'sale.completed')).toHaveLength(1);
  });
});

describe('findUnprinted', () => {
  const printResult = (sourceEventId: EventId, status: 'printed' | 'failed' | 'uncertain') => ({
    type: 'print.result' as const,
    actorId: ana,
    payload: () => ({ sourceEventId, jobId: uuidv7(), via: 'hub' as const, status }),
  });

  it('printed removes it; failed keeps it; uncertain keeps it and flags reprint', async () => {
    cart.addPlu('plu-adobo');
    await completeSale([cash(30000)], deps({ printEvent: () => Promise.resolve('queued') }));
    const sale = (await rows())[0];
    if (sale === undefined) throw new Error('no sale');
    expect(findUnprinted(await rows())).toHaveLength(1);
    await journal.appendEvents([printResult(sale.eventId, 'failed')]);
    expect(findUnprinted(await rows())[0]?.reprint).toBe(false);
    await journal.appendEvents([printResult(sale.eventId, 'uncertain')]);
    expect(findUnprinted(await rows())[0]?.reprint).toBe(true);
    await journal.appendEvents([printResult(sale.eventId, 'printed')]);
    expect(findUnprinted(await rows())).toHaveLength(0);
  });
});
