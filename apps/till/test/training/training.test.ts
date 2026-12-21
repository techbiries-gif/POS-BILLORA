import { describe, it, expect, beforeEach } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { computeXReading, printDocFor, renderText } from '@pos-base/core';
import {
  centavos,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type Invoice,
  type IsoTimestamp,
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
import { completeSale } from '../../src/sale/completeSale';
import { endTraining, startTraining, TrainingError } from '../../src/training/training';

const ana = 'user-1001' as UserId;
const ben = 'user-2001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const master = sampleMaster();
const cash = (n: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(n),
});

let db: TillDb;
let journal: Journal;
let cart: CartStore;
let prints: [JournalEvent, { kickDrawer?: boolean } | undefined][];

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

const approve = () => Promise.resolve({ supervisorId: ben });
const tdeps = (over: Partial<Parameters<typeof startTraining>[0]> = {}) => ({
  actorId: ana,
  journal,
  cart,
  requireSupervisor: approve,
  ...over,
});

const sell = async (): Promise<Invoice> => {
  cart.addPlu('plu-adobo', 1);
  return completeSale([cash(50000)], {
    journal,
    cart,
    actorId: ana,
    now: () => NOW,
    gate: () => ({ ok: true as const, businessDate: '2026-12-07' as BusinessDate }),
    printEvent: (e, o) => {
      prints.push([e, o]);
      return Promise.resolve('printed');
    },
  });
};
const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  db = createTillDb(`training-${uuidv7()}`);
  clearBlockingError();
  prints = [];
  journal = mkJournal();
  await journal.load();
  let i = 0;
  cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
});

describe('training mode', () => {
  it('start needs a supervisor: cancel writes nothing; approval journals training.started with supervisorId', async () => {
    expect(await startTraining(tdeps({ requireSupervisor: () => Promise.resolve(null) }))).toBe(
      false,
    );
    expect(await rows()).toHaveLength(0);
    expect(journal.getState().inTraining).toBe(false);

    expect(await startTraining(tdeps())).toBe(true);
    const [ev] = await rows();
    expect(ev?.type).toBe('training.started');
    expect(ev?.payload).toEqual({ supervisorId: ben });
    expect(ev?.actorId).toBe(ana);
    expect(journal.getState().inTraining).toBe(true);
  });

  it('refuses with a live bill, when already training, and when not training', async () => {
    cart.addPlu('plu-adobo', 1);
    await expect(startTraining(tdeps())).rejects.toMatchObject({
      code: 'BILL_OPEN',
      message: 'Finish or clear the current bill first',
    });
    cart.clear();
    await expect(endTraining(tdeps())).rejects.toBeInstanceOf(TrainingError);
    await startTraining(tdeps());
    await expect(startTraining(tdeps())).rejects.toMatchObject({ code: 'ALREADY_TRAINING' });
    cart.addPlu('plu-adobo', 1);
    await expect(endTraining(tdeps())).rejects.toMatchObject({ code: 'BILL_OPEN' });
  });

  it('training sales take T- numbers and never disturb live invoice numbers', async () => {
    const live1 = await sell();
    expect(live1.documentNo).toBe('0000000001');
    await startTraining(tdeps());
    const t1 = await sell();
    const t2 = await sell();
    expect(t1.documentNo).toBe('T-000001');
    expect(t2.documentNo).toBe('T-000002');
    expect(t1.training).toBe(true);
    await endTraining(tdeps());
    const live2 = await sell();
    expect(live2.documentNo).toBe('0000000002');
    expect(journal.getState().nextSerial.invoice).toBe(3);
    // the toggle events are sealed with the working flag (started: false, ended: true) and core accepts both
    const all = await rows();
    const started = all.find((e) => e.type === 'training.started');
    const ended = all.find((e) => e.type === 'training.ended');
    expect(started?.training).toBe(false);
    expect(ended?.training).toBe(true);
    expect(all.filter((e) => e.type === 'sale.completed').map((e) => e.training)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('training receipt carries the banner twice and its T- number; no drawer block; drawer never kicked', async () => {
    await startTraining(tdeps());
    const inv = await sell();
    await flush();
    const sale = (await rows()).find((e) => e.type === 'sale.completed');
    if (sale === undefined) throw new Error('no sale');
    expect(prints[0]?.[1]?.kickDrawer).toBe(false);
    const ctx = { master, invoiceById: (id: string) => (id === inv.id ? inv : undefined) };
    const doc = printDocFor(sale, ctx, { reprint: false, kickDrawer: false });
    expect(doc.some((b) => b.kind === 'drawer')).toBe(false);
    const text = renderText(doc, { width: 48 }).join('\n');
    // renderText prints the em dash as ASCII '-' (printer code page)
    expect(text.split('TRAINING - NOT A SALES INVOICE').length - 1).toBeGreaterThanOrEqual(2);
    expect(text).toContain('T-000001');
  });

  it('X reading after training excludes training amounts', async () => {
    const live = await sell();
    await startTraining(tdeps());
    await sell();
    await sell();
    await endTraining(tdeps());
    const x = computeXReading(await rows(), {
      readingNo: 1,
      to: '2026-12-07T11:00:00.000Z' as IsoTimestamp,
    });
    expect(x.totals.grossSales).toBe(live.totals.grossSales);
    expect(x.totals.counts.invoices).toBe(1);
  });

  it('reload keeps training on', async () => {
    await startTraining(tdeps());
    const again = mkJournal();
    expect((await again.load()).inTraining).toBe(true);
  });
});
