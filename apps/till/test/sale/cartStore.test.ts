import { describe, it, expect } from 'vitest';
import { sampleMaster, sampleCarts } from '@pos-base/core/testing';
import { centavos, quoteCart, CoreError, type ScPwdDetails } from '@pos-base/core';
import { createTillDb } from '../../src/db/schema';
import { createCartStore } from '../../src/sale/cartStore';

let n = 0;
const mk = (
  name = `cart-${++n}-${Math.random().toString(36).slice(2)}`,
  master = sampleMaster(),
) => {
  let i = 0;
  const make = () =>
    createCartStore({ db: createTillDb(name), master: () => master, newId: () => `id-${++i}` });
  return { name, master, make, store: make() };
};
const senior: ScPwdDetails = {
  holders: [{ kind: 'SC', idNo: 'SC-1', name: 'Lola' }],
  coverage: { mode: 'whole-bill' },
};

describe('cartStore', () => {
  it('defaults to the first active category by sortOrder', () => {
    const { store, master } = mk();
    const first = [...master.salesCategories]
      .filter((c) => c.active)
      .sort((a, b) => a.sortOrder - b.sortOrder)[0];
    expect(store.getView()?.cart.salesCategoryId).toBe(first?.id);
  });

  it('1,000.00 vatable in TAKE OUT: 100000 due, VATable 89285, VAT 10715; SC whole-bill 71428', () => {
    const { store } = mk();
    store.setSalesCategory('cat-take-out');
    store.addPlu('plu-open', 1, centavos(100000));
    const t = store.getView()?.quote.totals;
    expect(t?.totalDue).toBe(100000);
    expect(t?.vatableSales).toBe(89285);
    expect(t?.vatAmount).toBe(10715);
    store.setScPwd(senior);
    expect(store.getView()?.quote.totals.totalDue).toBe(71428);
    expect(sampleCarts().noteOpen1000.lines[0]?.openPrice).toBe(100000);
  });

  it('switching to DINE IN adds the service charge as core computes it', () => {
    const { store, master } = mk();
    store.setSalesCategory('cat-take-out');
    store.addPlu('plu-open', 1, centavos(100000));
    store.setSalesCategory('cat-dine-in');
    const v = store.getView();
    expect(v).not.toBeNull();
    if (v === null) return;
    expect(v.quote).toEqual(quoteCart(v.cart, master));
    expect(v.quote.totals.serviceCharge).toBeGreaterThan(0);
    expect(v.quote.totals.totalDue).toBeGreaterThan(100000);
  });

  it('setQty 0 / negative / fractional is rejected and leaves state unchanged', () => {
    const { store } = mk();
    const id = store.addPlu('plu-adobo', 2);
    const before = store.getView();
    for (const q of [0, -1, 1.5]) expect(() => store.setQty(id, q)).toThrow(/void/);
    expect(store.getView()).toBe(before);
    store.setQty(id, 3);
    expect(store.getView()?.cart.lines[0]?.qty).toBe(3);
  });

  it('same PLU twice makes two lines; voided lines stay but are excluded from totals', () => {
    const { store } = mk();
    const a = store.addPlu('plu-rice');
    store.addPlu('plu-rice');
    expect(store.getView()?.cart.lines).toHaveLength(2);
    const due = store.getView()?.quote.totals.totalDue ?? 0;
    store.voidLine(a, 'r1', 'sup');
    const v = store.getView();
    expect(v?.cart.lines[0]?.voided).toBe(true);
    expect(v?.cart.lines).toHaveLength(2);
    expect(v?.quote.totals.totalDue).toBeLessThan(due);
    expect(() => store.setQty(a, 2)).toThrow(/voided/);
  });

  it('a CoreError rejects the change and leaves the store untouched', () => {
    const { store } = mk();
    store.addPlu('plu-adobo');
    const before = store.getView();
    expect(() => store.addPlu('plu-open')).toThrow(CoreError);
    expect(() => store.setScPwd({ holders: [], coverage: { mode: 'whole-bill' } })).toThrow(
      CoreError,
    );
    expect(store.getView()).toBe(before);
  });

  it('reload restores the open draft; clear drops it', async () => {
    const { store, make } = mk();
    store.setSalesCategory('cat-take-out');
    store.addPlu('plu-open', 1, centavos(100000));
    store.setScPwd(senior);
    store.setDiners(3);
    await store.flush();
    const other = make();
    await other.load();
    const v = other.getView();
    expect(v?.cart.lines).toHaveLength(1);
    expect(v?.cart.diners).toBe(3);
    expect(v?.scPwd).toEqual(senior);
    expect(v?.quote.totals.totalDue).toBe(71428);
    const oldId = v?.cart.cartId;
    other.clear();
    await other.flush();
    expect(other.getView()?.cart.lines).toHaveLength(0);
    expect(other.getView()?.cart.cartId).not.toBe(oldId);
    const third = make();
    await third.load();
    expect(third.getView()?.cart.lines).toHaveLength(0);
  });

  it('open cart keeps its snapshot; an empty cart follows the latest', () => {
    let current = sampleMaster();
    const m1 = current;
    let i = 0;
    const store = createCartStore({
      db: createTillDb(`s-${Math.random()}`),
      master: () => current,
      newId: () => `x${++i}`,
    });
    expect(store.getView()?.master).toBe(m1);
    const m2 = { ...sampleMaster(), version: m1.version + 1 };
    current = m2;
    expect(store.getView()?.master).toBe(m2);
    store.addPlu('plu-rice');
    current = { ...sampleMaster(), version: m1.version + 2 };
    expect(store.getView()?.master).toBe(m2);
    store.clear();
    expect(store.getView()?.master).toBe(current);
  });

  it('no master data gives null', () => {
    const s = createCartStore({
      db: createTillDb(`n-${Math.random()}`),
      master: () => null,
      newId: () => 'a',
    });
    expect(s.getView()).toBeNull();
  });
});
