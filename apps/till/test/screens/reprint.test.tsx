import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleMaster } from '@pos-base/core/testing';
import {
  centavos,
  printDocFor,
  renderText,
  type BusinessDate,
  type BusinessId,
  type EventId,
  type Invoice,
  type JournalEvent,
  type Payment,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, setJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { createCartStore, type CartStore } from '../../src/sale/cartStore';
import { completeSale } from '../../src/sale/completeSale';
import { voidSale } from '../../src/sale/voidSale';
import { refund } from '../../src/sale/refund';
import { reprint, ReprintRefused, type ReprintDeps } from '../../src/sale/reprint';
import { openShift, closeShift } from '../../src/shift/shift';
import { runXReadingFull, runZReadingFull } from '../../src/readings/readings';
import { TransactionsScreen } from '../../src/screens/TransactionsScreen';
import type { PrintOptions, PrintOutcome } from '../../src/print/printer';

const ana = 'user-1001' as UserId;
const ben = 'user-2001' as UserId;
const NOW = new Date('2026-12-07T10:00:00.000Z');
const DAY = '2026-12-07' as BusinessDate;
const master = sampleMaster();
const cash = (n: number): Payment => ({
  tenderTypeId: 'tender-cash',
  kind: 'cash',
  amount: centavos(n),
});
const sup = (): Promise<{ supervisorId: UserId }> => Promise.resolve({ supervisorId: ben });

let db: TillDb;
let journal: Journal;
let cart: CartStore;
let prints: [JournalEvent, PrintOptions | undefined][];

const deps = (over: Partial<ReprintDeps> = {}): ReprintDeps => ({
  actorId: ana,
  journal,
  db,
  master,
  printEvent: (e, o) => {
    prints.push([e, o]);
    return Promise.resolve<PrintOutcome>('printed');
  },
  ...over,
});
const rows = (): Promise<JournalEvent[]> => db.journal.orderBy('seq').toArray();
const text = (e: JournalEvent, events: JournalEvent[], reprintFlag: boolean): string[] => {
  const invoices = new Map<string, Invoice>();
  for (const x of events) {
    if (x.type === 'sale.completed') invoices.set(x.payload.invoice.id, x.payload.invoice);
  }
  return renderText(
    printDocFor(e, { master, invoiceById: (id) => invoices.get(id) }, { reprint: reprintFlag }),
    { width: 48 },
  );
};

const sell = async (): Promise<Invoice> => {
  cart.addPlu('plu-adobo', 1);
  return completeSale([cash(50000)], {
    journal,
    cart,
    actorId: ana,
    now: () => NOW,
    gate: () => ({ ok: true as const, businessDate: DAY }),
    printEvent: () => Promise.resolve('printed' as const),
  });
};

const slipDeps = {
  actorId: ana,
  master,
  requireSupervisor: sup,
  printEvent: () => Promise.resolve('printed' as const),
};

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  vi.useRealTimers();
  // TransactionsScreen lists "today" from the wall clock; pin only Date so the fixture day is today.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  clearBlockingError();
  prints = [];
  db = createTillDb(`reprint-${uuidv7()}`);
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
  setJournal(journal);
  let i = 0;
  cart = createCartStore({ db, master: () => master, newId: () => `id-${++i}` });
});

describe('reprint()', () => {
  it('a sale: one document.reprinted, reprint:true, no drawer, serials untouched, preview says REPRINT', async () => {
    const inv = await sell();
    const all = await rows();
    const source = all.find((e) => e.type === 'sale.completed');
    if (source === undefined) throw new Error('no sale');
    const before = structuredClone(journal.getState().nextSerial);

    await reprint(source.eventId, deps());

    expect(journal.getState().nextSerial).toEqual(before);
    const after = await rows();
    expect(after.length).toBe(all.length + 1);
    const ev = after.at(-1);
    expect(ev?.type).toBe('document.reprinted');
    expect(ev?.payload).toEqual({ sourceEventId: source.eventId, documentNo: inv.documentNo });
    expect(ev?.actorId).toBe(ana);
    expect(prints).toHaveLength(1);
    expect(prints[0]?.[1]).toMatchObject({ reprint: true, kickDrawer: false });
    expect(after.filter((e) => e.type === 'document.reprinted')).toHaveLength(1);
    expect(text(source, after, true).join('\n')).toContain('REPRINT');
  });

  it('does not add a second document.reprinted when the printer already logged one', async () => {
    await sell();
    const source = (await rows()).find((e) => e.type === 'sale.completed');
    if (source === undefined) throw new Error('no sale');
    await reprint(
      source.eventId,
      deps({
        printEvent: async (e) => {
          await journal.appendEvents([
            {
              type: 'document.reprinted',
              actorId: ana,
              payload: () => ({ sourceEventId: e.eventId, documentNo: 'x' }),
            },
          ]);
          return 'printed';
        },
      }),
    );
    expect((await rows()).filter((e) => e.type === 'document.reprinted')).toHaveLength(1);
  });

  it('void slip and refund slip reprint', async () => {
    const a = await sell();
    const b = await sell();
    await voidSale(a.id, 'void-customer-changed', { ...slipDeps, journal, db });
    await refund(
      b.id,
      b.lines.map((l) => ({ lineId: l.lineId, qty: l.qty })),
      'void-damaged',
      [cash(b.totals.totalDue)],
      { ...slipDeps, journal, db },
    );
    const all = await rows();
    const slips = all.filter((e) => e.type === 'invoice.voided' || e.type === 'refund.issued');
    expect(slips).toHaveLength(2);
    for (const s of slips) {
      await reprint(s.eventId, deps());
      expect(text(s, all, true).join('\n')).toContain('REPRINT');
    }
    const logged = (await rows()).filter((e) => e.type === 'document.reprinted');
    expect(logged.map((e) => e.payload)).toEqual([
      { sourceEventId: slips[0]?.eventId, documentNo: '0000000001' },
      { sourceEventId: slips[1]?.eventId, documentNo: '0000000001' },
    ]);
    expect(prints.every(([, o]) => o?.kickDrawer === false)).toBe(true);
  });

  it('Z reprint shows the same grand totals as the original; X reprint works', async () => {
    await openShift(centavos(200000), ana, { journal, db, now: () => NOW });
    await sell();
    await sell();
    const x = await runXReadingFull({}, { actorId: ana, journal, db, now: () => NOW });
    await closeShift(centavos(200000), ana, { journal, db, now: () => NOW });
    const z = await runZReadingFull(DAY, {
      actorId: ana,
      journal,
      db,
      now: () => NOW,
      requireSupervisor: sup,
    });
    const before = journal.getState();

    await reprint(z.event.eventId, deps());
    await reprint(x.event.eventId, deps());

    const all = await rows();
    const gt = (lines: string[]): string[] => lines.filter((l) => /Grand Total/.test(l));
    const original = gt(text(z.event, all, false));
    expect(original).toHaveLength(2);
    expect(gt(text(z.event, all, true))).toEqual(original);
    const logged = all.filter((e) => e.type === 'document.reprinted').map((e) => e.payload);
    expect(logged).toEqual([
      { sourceEventId: z.event.eventId, documentNo: `Z-${String(z.reading.zCounter)}` },
      { sourceEventId: x.event.eventId, documentNo: `X-${String(x.reading.readingNo)}` },
    ]);
    const after = journal.getState();
    expect(after.nextSerial).toEqual(before.nextSerial);
    expect([after.zCounter, after.xCounter, after.grandTotal]).toEqual([
      before.zCounter,
      before.xCounter,
      before.grandTotal,
    ]);
  });

  it('refuses unknown ids and non-printable events without writing', async () => {
    await openShift(centavos(200000), ana, { journal, db, now: () => NOW });
    const shift = (await rows()).find((e) => e.type === 'shift.opened');
    if (shift === undefined) throw new Error('no shift');
    const n = (await rows()).length;
    await expect(reprint(shift.eventId, deps())).rejects.toMatchObject({ code: 'NOT_PRINTABLE' });
    await expect(reprint('nope' as EventId, deps())).rejects.toBeInstanceOf(ReprintRefused);
    expect((await rows()).length).toBe(n);
    expect(prints).toHaveLength(0);
  });
});

describe('TransactionsScreen reprint', () => {
  it('Reprint on a sale shows a REPRINT preview', async () => {
    await sell();
    const reprintFn = vi.fn((id: EventId) => reprint(id, deps()));
    render(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={rows}
        online
        master={master}
        reprint={reprintFn}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /0000000001/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Reprint' }));
    const preview = await screen.findByTestId('receipt-preview');
    expect(preview.textContent).toContain('REPRINT');
    expect(reprintFn).toHaveBeenCalledTimes(1);
    expect(prints[0]?.[1]).toMatchObject({ reprint: true, kickDrawer: false });
  });

  it('slip rows have a Reprint action', async () => {
    const a = await sell();
    await voidSale(a.id, 'void-customer-changed', { ...slipDeps, journal, db });
    render(
      <TransactionsScreen
        onBack={vi.fn()}
        actorId={ana}
        load={rows}
        online
        master={master}
        reprint={(id) => reprint(id, deps())}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: /Reprint Void slip/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('receipt-preview').textContent).toContain('REPRINT');
  });
});

describe('static', () => {
  it('reprint.issued appears nowhere in src/', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && readFileSync(p, 'utf8').includes('reprint.issued')) {
          hits.push(p);
        }
      }
    };
    walk(join(process.cwd(), 'src'));
    expect(hits).toEqual([]);
  });
});
