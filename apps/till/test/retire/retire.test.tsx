import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { sampleMaster } from '@pos-base/core/testing';
import {
  centavos,
  type BusinessId,
  type EventId,
  type JournalEvent,
  type MasterDataSnapshot,
  type StoreId,
  type TillId,
  type TillStatus,
  type UserId,
} from '../../src/core';
import { setTillDb } from '../../src/db/instance';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, setJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { createCartStore } from '../../src/sale/cartStore';
import { openShift, closeShift, ShiftError } from '../../src/shift/shift';
import { setMasterData, type MasterData } from '../../src/sync/masterData';
import { createConnectivity } from '../../src/sync/connectivity';
import { createOutbox } from '../../src/sync/outbox';
import type { HubClient } from '../../src/sync/hubClient';
import type { EventsResponse, TillHead } from '../../src/contracts';
import { RetiringBanner } from '../../src/retire/RetiringBanner';
import { shellBlock } from '../../src/retire/shell';
import { lastInvoiceDocumentNo, sealIfReady } from '../../src/retire/seal';
import { SaleBlockedError } from '../../src/retire/status';
import { ShiftOpenScreen } from '../../src/screens/ShiftOpenScreen';
import { RetiredScreen } from '../../src/screens/RetiredScreen';
import { startTraining } from '../../src/training/training';
import { completeSale } from '../../src/sale/completeSale';

const ana = 'user-1001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
let db: TillDb;
let journal: Journal;
let status: TillStatus;

const mkMaster = (s: TillStatus): MasterDataSnapshot => {
  const m = sampleMaster();
  return { ...m, till: { ...m.till, status: s, active: s !== 'retired' } };
};
const masters = new Map<TillStatus, MasterDataSnapshot>();
const stable = (s: TillStatus): MasterDataSnapshot => {
  let m = masters.get(s);
  if (m === undefined) {
    m = mkMaster(s);
    masters.set(s, m);
  }
  return m;
};
const fakeMaster = (): MasterData => ({
  load: () => Promise.resolve(stable(status)),
  refresh: () => Promise.resolve(),
  get: () => stable(status),
  subscribe: () => () => undefined,
  start: () => () => undefined,
});

const sellOne = async (): Promise<void> => {
  const cart = createCartStore({ db, master: () => sampleMaster(), newId: () => uuidv7() });
  cart.addPlu('plu-adobo', 1);
  await completeSale([{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(50000) }], {
    journal,
    cart,
    actorId: ana,
    now: () => NOW,
    gate: () => ({ ok: true as const, businessDate: '2026-12-07' as never }),
    printEvent: () => Promise.resolve('printed'),
  });
};
const ackAll = async (): Promise<void> => {
  await db.outbox.clear();
};
const deps = () => ({ db, journal: () => journal, status: () => status });
const types = async (): Promise<string[]> =>
  (await db.journal.orderBy('seq').toArray()).map((e) => e.type);

beforeEach(async () => {
  db = createTillDb(`retire-${uuidv7()}`);
  setTillDb(db);
  clearBlockingError();
  status = 'active';
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => NOW,
    newEventId: () => uuidv7() as EventId,
  });
  setJournal(journal);
  await journal.load();
  setMasterData(fakeMaster());
});
afterEach(() => {
  setMasterData(null);
  setJournal(null);
});

describe('no new sales while retiring', () => {
  const mk = (can: () => boolean) =>
    createCartStore({
      db,
      master: () => sampleMaster(),
      newId: () => uuidv7(),
      canStartSale: can,
    });

  it('an empty cart cannot get its first line', () => {
    const store = mk(() => false);
    expect(() => store.addPlu('plu-adobo', 1)).toThrow(SaleBlockedError);
    expect(store.getView()?.cart.lines).toHaveLength(0);
  });

  it('a cart whose lines are all voided counts as empty', () => {
    let can = true;
    const store = mk(() => can);
    const id = store.addPlu('plu-adobo', 1);
    store.voidLine(id, 'r', undefined);
    can = false;
    expect(() => store.addPlu('plu-adobo', 1)).toThrow(SaleBlockedError);
  });

  it('a bill started before the status changed can still grow, be voided or cleared', () => {
    let can = true;
    const store = mk(() => can);
    store.addPlu('plu-adobo', 1);
    can = false;
    expect(() => store.addPlu('plu-adobo', 1)).not.toThrow();
    store.clear();
    expect(() => store.addPlu('plu-adobo', 1)).toThrow(SaleBlockedError);
  });

  it('back to active: selling resumes', () => {
    let can = false;
    const store = mk(() => can);
    expect(() => store.addPlu('plu-adobo', 1)).toThrow();
    can = true;
    expect(() => store.addPlu('plu-adobo', 1)).not.toThrow();
  });
});

describe('retiring banner', () => {
  it('shows nothing while active', async () => {
    await openShift(centavos(200000), ana, { journal });
    render(<RetiringBanner />);
    expect(screen.queryByText('This till is being retired. No new sales.')).toBeNull();
  });

  it('retiring with a shift open: both lines', async () => {
    await openShift(centavos(200000), ana, { journal });
    status = 'retiring';
    render(<RetiringBanner />);
    expect(screen.getByText('This till is being retired. No new sales.')).toBeTruthy();
    expect(screen.getByText('Close the shift to finish retiring this till.')).toBeTruthy();
  });

  it('retiring without a shift: only the first line', () => {
    status = 'retiring';
    render(<RetiringBanner />);
    expect(screen.getByText('This till is being retired. No new sales.')).toBeTruthy();
    expect(screen.queryByText('Close the shift to finish retiring this till.')).toBeNull();
  });
});

describe('sealing', () => {
  it('does nothing unless the till is retiring', async () => {
    expect(await sealIfReady(deps())).toBe('not_retiring');
    status = 'retired';
    expect(await sealIfReady(deps())).toBe('not_retiring');
    expect(await types()).toEqual([]);
  });

  it('waits while a shift is open', async () => {
    await openShift(centavos(200000), ana, { journal });
    status = 'retiring';
    await ackAll();
    expect(await sealIfReady(deps())).toBe('shift_open');
    expect(await types()).not.toContain('till.retired');
  });

  it('waits while in training', async () => {
    await openShift(centavos(200000), ana, { journal });
    status = 'retiring';
    await startTraining({
      actorId: ana,
      journal,
      cart: createCartStore({ db, master: () => sampleMaster(), newId: () => uuidv7() }),
      requireSupervisor: () => Promise.resolve({ supervisorId: ana }),
    });
    await closeShift(centavos(200000), ana, { journal, db });
    await ackAll();
    expect(await sealIfReady(deps())).toBe('training');
    expect(await types()).not.toContain('till.retired');
  });

  it('waits while any record is unacknowledged, then seals once with the last invoice number', async () => {
    await openShift(centavos(200000), ana, { journal });
    await sellOne();
    await closeShift(centavos(250000), ana, { journal, db });
    status = 'retiring';
    expect(await sealIfReady(deps())).toBe('records_unsent');
    expect(await types()).not.toContain('till.retired');

    await ackAll();
    expect(await sealIfReady(deps())).toBe('sealed');
    const all = await db.journal.orderBy('seq').toArray();
    const sealed = all.at(-1) as JournalEvent;
    expect(sealed.type).toBe('till.retired');
    const sale = all.find((e) => e.type === 'sale.completed');
    expect(sale?.type === 'sale.completed' ? sale.payload.invoice.documentNo : '').not.toBe('');
    expect(sealed.payload).toEqual({
      lastInvoiceDocumentNo: sale?.type === 'sale.completed' ? sale.payload.invoice.documentNo : '',
    });
    expect(lastInvoiceDocumentNo(journal.getState())).toBe(
      (sealed.payload as { lastInvoiceDocumentNo: string }).lastInvoiceDocumentNo,
    );
    // the terminal event itself waits in the outbox until the hub acknowledges it
    expect(await db.outbox.count()).toBe(1);
  });

  it('a till with no sales seals with lastInvoiceDocumentNo null', async () => {
    status = 'retiring';
    expect(await sealIfReady(deps())).toBe('sealed');
    const [e] = await db.journal.toArray();
    expect(e?.payload).toEqual({ lastInvoiceDocumentNo: null });
  });

  it('never seals twice, even from a second journal over the same database (reload / tab)', async () => {
    status = 'retiring';
    expect(await sealIfReady(deps())).toBe('sealed');
    expect(await sealIfReady(deps())).toBe('already_sealed');
    await ackAll();
    expect(await sealIfReady(deps())).toBe('already_sealed');
    const second = createJournal(db, {
      identity: () => ({
        businessId: 'biz-1' as BusinessId,
        storeId: 'store-1' as StoreId,
        tillId: 'till-1' as TillId,
      }),
      cutoff: () => '05:00',
      now: () => NOW,
      newEventId: () => uuidv7() as EventId,
    });
    await second.load();
    expect(await sealIfReady({ db, journal: () => second, status: () => status })).toBe(
      'already_sealed',
    );
    expect((await types()).filter((t) => t === 'till.retired')).toHaveLength(1);
  });

  it('a stale journal view racing a seal cannot add a second one', async () => {
    status = 'retiring';
    const stale = createJournal(db, {
      identity: () => ({
        businessId: 'biz-1' as BusinessId,
        storeId: 'store-1' as StoreId,
        tillId: 'till-1' as TillId,
      }),
      cutoff: () => '05:00',
      now: () => NOW,
      newEventId: () => uuidv7() as EventId,
    });
    await stale.load(); // empty view
    await sealIfReady(deps());
    await ackAll();
    expect(await sealIfReady({ db, journal: () => stale, status: () => status })).toBe(
      'already_sealed',
    );
    expect((await types()).filter((t) => t === 'till.retired')).toHaveLength(1);
  });
});

describe('retired block', () => {
  it('says finishing while the outbox holds records, then the final message', async () => {
    await db.outbox.put({ seq: 1, eventId: 'e1', attempts: 0, lastError: null });
    render(<RetiredScreen />);
    expect(await screen.findByText('Finishing — sending the last records to the hub')).toBeTruthy();
    await db.outbox.clear();
    expect(
      await screen.findByText('This till has been retired. All its sales have been sent.'),
    ).toBeTruthy();
  });

  it('does not claim "retired" before the outbox has been read', () => {
    render(<RetiredScreen />);
    expect(screen.queryByText(/All its sales have been sent/)).toBeNull();
  });

  it('beats the re-pair screen, but only once sealed', () => {
    const base = { blocking: false, needsRepair: true, phase: 'login' };
    expect(shellBlock({ ...base, sealed: false })).toBe('repair');
    expect(shellBlock({ ...base, sealed: true })).toBe('retired');
    expect(shellBlock({ ...base, sealed: true, blocking: true })).toBe('blocking');
    expect(shellBlock({ ...base, sealed: false, needsRepair: false })).toBeNull();
    expect(shellBlock({ ...base, sealed: false, phase: 'pairing' })).toBeNull();
  });
});

describe('head report', () => {
  it('sends the last journal seq and the live sales after the batch', async () => {
    await openShift(centavos(200000), ana, { journal }); // seq 1
    await sellOne(); // seq 2 (+ print results maybe)
    await sellOne();
    await sellOne();
    const all = await db.journal.orderBy('seq').toArray();
    const lastSeq = all.at(-1)?.seq ?? 0;
    const sales = all.filter((e) => e.type === 'sale.completed');
    expect(sales).toHaveLength(3);
    // only the rows up to the first sale are in the outbox batch
    const firstSale = sales[0]?.seq ?? 0;
    await db.outbox.where('seq').above(firstSale).delete();
    const heads: Array<TillHead | undefined> = [];
    const client = {
      origin: 'http://hub',
      postEvents: (events: JournalEvent[], head?: TillHead): Promise<EventsResponse> => {
        heads.push(head);
        return Promise.resolve({
          results: events.map((e) => ({ eventId: e.eventId, status: 'stored' as const })),
          cursor: { hubContiguousSeq: 0, cloudAckedSeq: 0, missing: [] },
        });
      },
    } as unknown as HubClient;
    const ob = createOutbox({ db, client: () => client, connectivity: createConnectivity() });
    await ob.runOnce();
    expect(heads[0]).toEqual({ seq: lastSeq, unsentSales: 2 });
  });

  it('counts no training sales and reports 0 when everything is in the batch', async () => {
    await openShift(centavos(200000), ana, { journal });
    await sellOne();
    const lastSeq = (await db.journal.orderBy('seq').last())?.seq ?? 0;
    let head: TillHead | undefined;
    const client = {
      origin: 'http://hub',
      postEvents: (events: JournalEvent[], h?: TillHead): Promise<EventsResponse> => {
        head = h;
        return Promise.resolve({
          results: events.map((e) => ({ eventId: e.eventId, status: 'stored' as const })),
          cursor: { hubContiguousSeq: 0, cloudAckedSeq: 0, missing: [] },
        });
      },
    } as unknown as HubClient;
    const ob = createOutbox({ db, client: () => client, connectivity: createConnectivity() });
    await ob.runOnce();
    expect(head).toEqual({ seq: lastSeq, unsentSales: 0 });
  });
});

describe('no new shifts while retiring', () => {
  it('openShift is refused while retiring and journals nothing', async () => {
    status = 'retiring';
    await expect(openShift(centavos(200000), ana, { journal })).rejects.toMatchObject({
      code: 'TILL_RETIRING',
      message: 'This till is being retired. No new shifts.',
    });
    expect(await types()).toEqual([]);
    expect(ShiftError).toBeTruthy();
  });

  it('an open shift can still be closed while retiring', async () => {
    await openShift(centavos(200000), ana, { journal });
    status = 'retiring';
    await closeShift(centavos(200000), ana, { journal, db });
    expect(journal.getState().openShiftId).toBeNull();
  });

  it('back to active: a shift can open', async () => {
    status = 'retiring';
    status = 'active';
    await expect(openShift(centavos(200000), ana, { journal })).resolves.toBeTruthy();
  });

  it('the open-shift screen shows the message and disables the button', () => {
    status = 'retiring';
    render(<ShiftOpenScreen actorId={ana} onOpened={() => undefined} />);
    expect(screen.getByText('This till is being retired. No new shifts.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Open shift' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
