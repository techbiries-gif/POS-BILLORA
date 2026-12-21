import { useSyncExternalStore } from 'react';
import {
  quoteCart,
  type Cart,
  type CartLine,
  type Centavos,
  type InvoiceLine,
  type InvoiceTotals,
  type MasterDataSnapshot,
  type ScPwdDetails,
} from '../core';
import type { TillDb } from '../db/schema';
import { tillDb } from '../db/instance';
import { getMasterData } from '../sync/masterData';
import { uuidv7 } from '../ids';
import { canStartSale, SaleBlockedError } from '../retire/status';

/** What a screen renders. `quote` is always core's `quoteCart` — never computed locally. */
export interface CartView {
  cart: Cart;
  scPwd: ScPwdDetails | null;
  quote: { lines: InvoiceLine[]; totals: InvoiceTotals };
  /** The snapshot this bill is priced against (held until completed or cleared). */
  master: MasterDataSnapshot;
}

export interface CartStore {
  /** Restore the most recent draft (call once at boot, after master data loaded). */
  load(): Promise<void>;
  /** Null when there is no master data at all (screens show NoMasterDataScreen). */
  getView(): CartView | null;
  subscribe(listener: () => void): () => void;
  setSalesCategory(id: string): void;
  setDiners(n: number): void;
  /** Each ring-up is its own line (Raptor); returns the new lineId. */
  addPlu(pluId: string, qty?: number, openPrice?: Centavos): string;
  setQty(lineId: string, qty: number): void;
  /**
   * Marks the line `voided: true`; reason/supervisor are NOT stored on the cart line (core's CartLine has no
   * such fields). The `line.voided` journal event is emitted by the void dialog (Task 16).
   */
  voidLine(lineId: string, reasonId: string, supervisorId?: string): void;
  setScPwd(d: ScPwdDetails | null): void;
  clear(): void;
  /** Resolves when every pending draft write has finished (tests / before navigating away). */
  flush(): Promise<void>;
}

type DraftBody = {
  cartId: string;
  cart: Cart;
  scPwd: ScPwdDetails | null;
  masterVersion: number;
  updatedAt: number;
};

interface State {
  /** Null until something is changed; an untouched cart is derived from the latest snapshot. */
  cart: Cart | null;
  pendingId: string | null;
  scPwd: ScPwdDetails | null;
  /** Snapshot reference captured when the first line is added; null while the cart is empty. */
  held: MasterDataSnapshot | null;
}

const requireInt = (n: number, what: string): void => {
  if (!Number.isInteger(n) || n < 1)
    throw new RangeError(`${what} must be a whole number of 1 or more`);
};

export function createCartStore(deps: {
  db: TillDb;
  master: () => MasterDataSnapshot | null;
  newId: () => string;
  /** False while the till is being retired: an empty cart then cannot get its first line. */
  canStartSale?: () => boolean;
}): CartStore {
  const { db, newId } = deps;
  let state: State = { cart: null, pendingId: null, scPwd: null, held: null };
  let view: { key: State; snap: MasterDataSnapshot; value: CartView } | null = null;
  const listeners = new Set<() => void>();
  let writes: Promise<void> = Promise.resolve();

  /** Default = first active sales category by sortOrder. */
  const defaultCategory = (m: MasterDataSnapshot): string => {
    const first = m.salesCategories
      .filter((c) => c.active)
      .sort((a, b) => a.sortOrder - b.sortOrder)[0];
    if (first === undefined) throw new Error('No active sales category in master data');
    return first.id;
  };

  const snapshot = (): MasterDataSnapshot | null => state.held ?? deps.master();

  const currentCart = (m: MasterDataSnapshot): Cart => {
    if (state.cart !== null) return state.cart;
    state.pendingId ??= newId();
    return { cartId: state.pendingId, salesCategoryId: defaultCategory(m), lines: [], diners: 1 };
  };

  const notify = (): void => {
    for (const l of listeners) l();
  };

  const persist = (): void => {
    const { cart, scPwd, held } = state;
    if (cart === null) return;
    const row: DraftBody = {
      cartId: cart.cartId,
      cart,
      scPwd,
      masterVersion: (held ?? deps.master())?.version ?? 0,
      updatedAt: Date.now(),
    };
    // One open bill at a time: the single draft row is replaced.
    writes = writes
      .then(() =>
        db.transaction('rw', db.drafts, async () => {
          await db.drafts.clear();
          await db.drafts.put(row);
        }),
      )
      .catch(() => undefined);
  };

  const withCart = (): { m: MasterDataSnapshot; cart: Cart } => {
    const m = snapshot();
    if (m === null) throw new Error('No master data');
    return { m, cart: currentCart(m) };
  };

  /** Quote first; only if core accepts it is the change committed (a CoreError leaves state untouched). */
  const commit = (m: MasterDataSnapshot, cart: Cart, scPwd: ScPwdDetails | null): void => {
    quoteCart(cart, m, scPwd ?? undefined);
    const held = cart.lines.length > 0 ? m : null;
    state = { cart, pendingId: state.pendingId, scPwd, held };
    persist();
    notify();
  };

  const findLine = (cart: Cart, lineId: string): CartLine => {
    const line = cart.lines.find((l) => l.lineId === lineId);
    if (line === undefined) throw new Error(`No such line ${lineId}`);
    return line;
  };

  const replaceLine = (cart: Cart, lineId: string, patch: Partial<CartLine>): Cart => ({
    ...cart,
    lines: cart.lines.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l)),
  });

  return {
    async load() {
      const rows = (await db.drafts.toArray()) as unknown as DraftBody[];
      const latest = rows.sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (latest === undefined) return;
      // Only one snapshot is cached (the latest), so a draft always resumes against the current cache even
      // when its stored masterVersion is older; the cache only advances on a refresh. Documented trade-off.
      state = {
        cart: latest.cart,
        pendingId: null,
        scPwd: latest.scPwd,
        held: latest.cart.lines.length > 0 ? deps.master() : null,
      };
      notify();
    },
    getView() {
      const m = snapshot();
      if (m === null) return null;
      if (view !== null && view.key === state && view.snap === m) return view.value;
      const cart = currentCart(m);
      const value: CartView = {
        cart,
        scPwd: state.scPwd,
        quote: quoteCart(cart, m, state.scPwd ?? undefined),
        master: m,
      };
      view = { key: state, snap: m, value };
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSalesCategory(id) {
      const { m, cart } = withCart();
      commit(m, { ...cart, salesCategoryId: id }, state.scPwd);
    },
    setDiners(n) {
      requireInt(n, 'Diners');
      const { m, cart } = withCart();
      commit(m, { ...cart, diners: n }, state.scPwd);
    },
    addPlu(pluId, qty = 1, openPrice) {
      requireInt(qty, 'Quantity');
      const { m, cart } = withCart();
      // A bill that already had lines may be finished; only the START of a new sale is refused.
      if (!cart.lines.some((l) => l.voided !== true) && deps.canStartSale?.() === false)
        throw new SaleBlockedError();
      const lineId = newId();
      const line: CartLine = {
        lineId,
        pluId,
        qty,
        ...(openPrice === undefined ? {} : { openPrice }),
      };
      commit(m, { ...cart, lines: [...cart.lines, line] }, state.scPwd);
      return lineId;
    },
    setQty(lineId, qty) {
      requireInt(qty, 'Quantity (use void to remove a line)');
      const { m, cart } = withCart();
      if (findLine(cart, lineId).voided === true)
        throw new Error('A voided line cannot change quantity');
      commit(m, replaceLine(cart, lineId, { qty }), state.scPwd);
    },
    voidLine(lineId) {
      const { m, cart } = withCart();
      findLine(cart, lineId);
      commit(m, replaceLine(cart, lineId, { voided: true }), state.scPwd);
    },
    setScPwd(d) {
      const { m, cart } = withCart();
      commit(m, cart, d);
    },
    clear() {
      state = { cart: null, pendingId: null, scPwd: null, held: null };
      writes = writes.then(() => db.drafts.clear()).catch(() => undefined);
      notify();
    },
    flush: () => writes,
  };
}

let defaultStore: CartStore | null = null;

/** The till's single cart store, wired to the shared Dexie handle and the latest master snapshot. */
export const cartStore = (): CartStore => {
  defaultStore ??= createCartStore({
    db: tillDb(),
    master: getMasterData,
    newId: uuidv7,
    canStartSale,
  });
  return defaultStore;
};

export const setCartStore = (s: CartStore | null): void => {
  defaultStore = s;
};

/** Current bill, or `null` when there is no master data (show NoMasterDataScreen). Actions: `cartStore()`. */
export function useCart(): CartView | null {
  const s = cartStore();
  return useSyncExternalStore(s.subscribe, s.getView, s.getView);
}
