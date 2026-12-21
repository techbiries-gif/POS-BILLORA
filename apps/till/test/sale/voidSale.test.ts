import { describe, it, expect, beforeEach } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { computeZReading } from '@pos-base/core';
import {
  centavos,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type Invoice,
  type InvoiceId,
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
import { voidSale, VoidRefused, type VoidSaleDeps } from '../../src/sale/voidSale';

const ana = 'user-1001' as UserId;
const ben = 'user-2001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const master = sampleMaster();
const cash = (n: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(n),
});
const REASON = 'void-customer-changed';

let db: TillDb;
let journal: Journal;
let cart: CartStore;
let prints: [JournalEvent, { kickDrawer?: boolean } | undefined][];
let supervisorCalls: string[];

const deps = (over: Partial<VoidSaleDeps> = {}): VoidSaleDeps => ({
  actorId: ana,
  journal,
  db,
  master,
  requireSupervisor: (r) => {
    supervisorCalls.push(r);
    return Promise.resolve({ supervisorId: ben });
  },
  printEvent: (e, o) => {
    prints.push([e, o]);
    return Promise.resolve('printed');
  },
  ...over,
});

const saleDeps = () => ({
  journal,
  cart,
  actorId: ana,
  now: () => NOW,
  gate: () => ({ ok: true as const, businessDate: '2026-12-07' as BusinessDate }),
  printEvent: () => Promise.resolve('printed' as const),
});

const sell = async (): Promise<Invoice> => {
  cart.addPlu('plu-adobo', 1);
  return completeSale([cash(50000)], saleDeps());
};
const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();

beforeEach(async () => {
  db = createTillDb(`void-${uuidv7()}`);
  clearBlockingError();
  prints = [];
  supervisorCalls = [];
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
  await journal.load();
  let i = 0;
  cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
});

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof VoidRefused) return e.code;
    throw e;
  }
  return 'none';
};

describe('voidSale', () => {
  it('voids with a supervisor and reason, prints the slip, own series (invoice no. unaffected)', async () => {
    const a = await sell();
    const b = await sell();
    const ev = await voidSale(a.id, REASON, deps());
    expect(ev?.type).toBe('invoice.voided');
    expect(ev?.payload).toMatchObject({
      invoiceId: a.id,
      invoiceDocumentNo: a.documentNo,
      slipNo: 1,
      slipDocumentNo: '0000000001',
      reasonId: REASON,
      supervisorId: ben,
      reversed: a.totals,
      payments: a.payments,
    });
    expect(supervisorCalls).toHaveLength(1);
    expect(prints).toHaveLength(1);
    expect(prints[0]?.[1]?.kickDrawer).toBe(true); // cash sale: cash is handed back

    const ev2 = await voidSale(b.id, REASON, deps());
    expect(ev2?.payload).toMatchObject({ slipNo: 2 });
    expect(journal.getState().nextSerial.invoice).toBe(3);
    expect(journal.getState().nextSerial.void).toBe(3);
    const c = await sell();
    expect(c.serialNo).toBe(3);
  });

  it('a second void of the same invoice is refused before asking for a supervisor', async () => {
    const a = await sell();
    await voidSale(a.id, REASON, deps());
    supervisorCalls = [];
    expect(await codeOf(voidSale(a.id, REASON, deps()))).toBe('ALREADY_VOIDED');
    expect(supervisorCalls).toHaveLength(0);
    expect((await rows()).filter((e) => e.type === 'invoice.voided')).toHaveLength(1);
  });

  it('is refused after that day has been Z-read', async () => {
    const a = await sell();
    const z = computeZReading(await rows(), {
      businessDate: '2026-12-07' as BusinessDate,
      to: NOW.toISOString() as IsoTimestamp,
    });
    await journal.appendEvents([
      { type: 'reading.z', actorId: ben, payload: () => ({ reading: z }) },
    ]);
    const err: unknown = await voidSale(a.id, REASON, deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoidRefused);
    expect((err as VoidRefused).code).toBe('VOID_AFTER_Z');
    expect((err as VoidRefused).message).toContain('use refund instead');
    expect(supervisorCalls).toHaveLength(0);
  });

  it('a cancelled supervisor prompt writes nothing and returns null', async () => {
    const a = await sell();
    const before = (await rows()).length;
    const res = await voidSale(
      a.id,
      REASON,
      deps({ requireSupervisor: () => Promise.resolve(null) }),
    );
    expect(res).toBeNull();
    expect((await rows()).length).toBe(before);
    expect(prints).toHaveLength(0);
  });

  it('needs a valid invoice-void reason and an existing invoice', async () => {
    const a = await sell();
    expect(await codeOf(voidSale(a.id, '', deps()))).toBe('REASON_REQUIRED');
    expect(await codeOf(voidSale(a.id, 'void-damaged', deps()))).toBe('REASON_REQUIRED');
    expect(await codeOf(voidSale('missing' as InvoiceId, REASON, deps()))).toBe('NOT_FOUND');
    expect(supervisorCalls).toHaveLength(0);
  });

  it('a card-only sale does not kick the drawer', async () => {
    cart.addPlu('plu-adobo', 1);
    const due = cart.getView()?.quote.totals.totalDue ?? centavos(0);
    const inv = await completeSale(
      [{ tenderTypeId: 'tender-card', kind: 'card', amount: due, reference: '1234' }],
      saleDeps(),
    );
    await voidSale(inv.id, REASON, deps());
    expect(prints[0]?.[1]?.kickDrawer).toBe(false);
  });
});
