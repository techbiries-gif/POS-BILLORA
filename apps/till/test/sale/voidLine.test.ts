import { describe, it, expect, beforeEach } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { validateEvent, type PayloadByType } from '@pos-base/core';
import type { BusinessId, Cart, EventId, StoreId, TillId, UserId } from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { createCartStore, type CartStore } from '../../src/sale/cartStore';
import { uuidv7 } from '../../src/ids';
import { voidCartLine, VoidLineError } from '../../src/sale/voidLine';

const ana = 'user-1001' as UserId;
const noSupervisor = () => Promise.resolve(null);
let db: TillDb;
let journal: Journal;
let cart: CartStore;
let ids = 0;

const newCart = (): CartStore => {
  const master = sampleMaster();
  return createCartStore({ db, master: () => master, newId: () => `id-${++ids}` });
};

beforeEach(async () => {
  db = createTillDb(`void-${uuidv7()}`);
  journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date('2026-12-07T10:00:00.000Z'),
    newEventId: () => uuidv7() as EventId,
  });
  await journal.load();
  cart = newCart();
});

const events = () => db.journal.orderBy('seq').toArray();

/** A bill whose only line was already sent to the kitchen (R2 sets this; R1 has no UI for it). */
const sentLineCart = async (): Promise<string> => {
  const c: Cart = {
    cartId: 'cart-sent',
    salesCategoryId: 'cat-dine-in',
    diners: 1,
    lines: [{ lineId: 'sent-1', pluId: 'plu-adobo', qty: 1, sentToKitchen: true }],
  };
  await db.drafts.put({
    cartId: c.cartId,
    cart: c,
    scPwd: null,
    masterVersion: 1,
    updatedAt: 1,
  } as never);
  cart = newCart();
  await cart.load();
  return 'sent-1';
};

describe('voidCartLine', () => {
  it('emits line.voided (valid for core) then marks the line voided', async () => {
    const adobo = cart.addPlu('plu-adobo');
    cart.addPlu('plu-rice');
    const before = cart.getView()!.quote.lines.find((l) => l.lineId === adobo)!;
    await voidCartLine(
      { lineId: adobo, reasonId: 'void-wrong-item', actorId: ana },
      { journal, cart, requireSupervisor: noSupervisor },
    );
    const all = await events();
    expect(all).toHaveLength(1);
    const e = all[0]!;
    expect(e.type).toBe('line.voided');
    expect(e.actorId).toBe(ana);
    const payload = e.payload as PayloadByType['line.voided'];
    expect(payload).toEqual({
      cartId: cart.getView()!.cart.cartId,
      line: before,
      reasonId: 'void-wrong-item',
    });
    expect(validateEvent(e).ok).toBe(true);
    expect(cart.getView()!.cart.lines.find((l) => l.lineId === adobo)?.voided).toBe(true);
    expect(cart.getView()!.quote.lines).toHaveLength(1);
  });

  it('Other requires text and carries reasonText', async () => {
    const id = cart.addPlu('plu-adobo');
    const deps = { journal, cart, requireSupervisor: noSupervisor };
    await expect(
      voidCartLine({ lineId: id, reasonId: 'other', reasonText: '  ', actorId: ana }, deps),
    ).rejects.toBeInstanceOf(VoidLineError);
    expect(await events()).toHaveLength(0);
    await voidCartLine(
      { lineId: id, reasonId: 'other', reasonText: 'Guest left', actorId: ana },
      deps,
    );
    const e = (await events())[0]!;
    expect(e.payload).toMatchObject({ reasonId: 'other', reasonText: 'Guest left' });
    expect(validateEvent(e).ok).toBe(true);
  });

  it('a sent line cancelled at the supervisor prompt stays intact, no event', async () => {
    const id = await sentLineCart();
    const asked: string[] = [];
    const res = await voidCartLine(
      { lineId: id, reasonId: 'void-wrong-item', actorId: ana },
      {
        journal,
        cart,
        requireSupervisor: (r) => {
          asked.push(r);
          return Promise.resolve(null);
        },
      },
    );
    expect(res).toBe('cancelled');
    expect(asked).toEqual(['Void a line already sent to the kitchen']);
    expect(await events()).toHaveLength(0);
    expect(cart.getView()!.cart.lines[0]?.voided).toBeUndefined();
  });

  it('a sent line with a supervisor records supervisorId', async () => {
    const id = await sentLineCart();
    const res = await voidCartLine(
      { lineId: id, reasonId: 'void-wrong-item', actorId: ana },
      {
        journal,
        cart,
        requireSupervisor: () => Promise.resolve({ supervisorId: 'user-2001' as UserId }),
      },
    );
    expect(res).toBe('voided');
    const e = (await events())[0]!;
    expect(e.payload).toMatchObject({ supervisorId: 'user-2001' });
    expect(validateEvent(e).ok).toBe(true);
    expect(cart.getView()!.cart.lines[0]?.voided).toBe(true);
  });

  it('if the append fails the line stays live', async () => {
    const id = cart.addPlu('plu-adobo');
    const failing = {
      ...journal,
      appendEvents: () => Promise.reject(new Error('disk')),
    } as Journal;
    await expect(
      voidCartLine(
        { lineId: id, reasonId: 'void-wrong-item', actorId: ana },
        { journal: failing, cart, requireSupervisor: noSupervisor },
      ),
    ).rejects.toThrow('disk');
    expect(cart.getView()!.cart.lines[0]?.voided).toBeUndefined();
  });
});
