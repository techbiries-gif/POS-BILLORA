import { describe, it, expect, vi, afterEach } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { createTillDb } from '../../src/db/schema';
import { createMasterData } from '../../src/sync/masterData';
import { createConnectivity } from '../../src/sync/connectivity';
import { HubUnreachable, type HubClient } from '../../src/sync/hubClient';
import type { MasterResponse } from '../../src/contracts';

let n = 0;
const dbName = (): string => `master-test-${++n}-${Math.random().toString(36).slice(2)}`;

function stubClient(impl: (since?: number) => Promise<MasterResponse | 'not-modified'>): {
  client: HubClient;
  master: ReturnType<typeof vi.fn>;
} {
  const master = vi.fn(impl);
  return { client: { master } as unknown as HubClient, master };
}

const v = (version: number): MasterResponse => ({
  version,
  snapshot: { ...sampleMaster(), version },
});

afterEach(() => vi.restoreAllMocks());

describe('masterData', () => {
  it('first boot with hub down and empty cache yields null, no throw', async () => {
    const { client } = stubClient(() => Promise.reject(new HubUnreachable()));
    const m = createMasterData({ db: createTillDb(dbName()), client: () => client });
    expect(await m.load()).toBeNull();
    await expect(m.refresh()).resolves.toBeUndefined();
    expect(m.get()).toBeNull();
  });

  it('refresh stores the snapshot; it survives a reload and is sent as since', async () => {
    const name = dbName();
    const a = stubClient(() => Promise.resolve(v(3)));
    const m1 = createMasterData({ db: createTillDb(name), client: () => a.client });
    await m1.refresh();
    expect(m1.get()?.version).toBe(3);

    const b = stubClient(() => Promise.resolve('not-modified'));
    const m2 = createMasterData({ db: createTillDb(name), client: () => b.client });
    expect((await m2.load())?.version).toBe(3);
    await m2.refresh();
    expect(b.master).toHaveBeenCalledWith(3);
    expect(m2.get()?.version).toBe(3);
  });

  it('304 is a no-op: same object reference, no notification', async () => {
    const res: (MasterResponse | 'not-modified')[] = [v(1), 'not-modified'];
    const { client } = stubClient(() => Promise.resolve(res.shift() ?? 'not-modified'));
    const m = createMasterData({ db: createTillDb(dbName()), client: () => client });
    await m.refresh();
    const first = m.get();
    const listener = vi.fn();
    m.subscribe(listener);
    await m.refresh();
    expect(m.get()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
  });

  it('a newer version replaces the old one atomically and notifies; get() is reference-stable', async () => {
    const res = [v(1), v(2)];
    const { client } = stubClient(() => Promise.resolve(res.shift() ?? 'not-modified'));
    const db = createTillDb(dbName());
    const m = createMasterData({ db, client: () => client });
    await m.refresh();
    const first = m.get();
    expect(m.get()).toBe(first);
    const listener = vi.fn();
    m.subscribe(listener);
    await m.refresh();
    expect(m.get()?.version).toBe(2);
    expect(m.get()).not.toBe(first);
    expect(first?.version).toBe(1); // an open cart holding `first` is unaffected
    expect(listener).toHaveBeenCalledTimes(1);
    expect(await db.master.count()).toBe(1);
    expect((await db.master.get('snapshot'))?.value).toMatchObject({ version: 2 });
  });

  it('rejects an invalid snapshot, warns, keeps the old one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bad = { version: 2, snapshot: { ...sampleMaster(), version: 2, plus: 'nope' } };
    const res = [v(1), bad as unknown as MasterResponse];
    const { client } = stubClient(() => Promise.resolve(res.shift() ?? 'not-modified'));
    const db = createTillDb(dbName());
    const m = createMasterData({ db, client: () => client });
    await m.refresh();
    await m.refresh();
    expect(m.get()?.version).toBe(1);
    expect(warn).toHaveBeenCalled();
    expect((await db.master.get('snapshot'))?.value).toMatchObject({ version: 1 });
  });

  it('keeps cache when the hub is unreachable and when no client is configured', async () => {
    const name = dbName();
    const ok = stubClient(() => Promise.resolve(v(1)));
    await createMasterData({ db: createTillDb(name), client: () => ok.client }).refresh();
    const down = stubClient(() => Promise.reject(new HubUnreachable()));
    const m = createMasterData({ db: createTillDb(name), client: () => down.client });
    await m.load();
    await m.refresh();
    expect(m.get()?.version).toBe(1);
    const none = createMasterData({ db: createTillDb(name), client: () => null });
    await none.load();
    await none.refresh();
    expect(none.get()?.version).toBe(1);
  });

  it('start(): refreshes on boot, on reconnect, and every 5 minutes; stop() cleans up', async () => {
    const { client, master } = stubClient(() => Promise.resolve('not-modified'));
    const c = createConnectivity();
    const timer: { tick: (() => void) | null } = { tick: null };
    let interval = 0;
    const cleared = vi.fn();
    const m = createMasterData({
      db: createTillDb(dbName()),
      client: () => client,
      connectivity: c,
      setInterval: (fn, ms) => {
        timer.tick = fn;
        interval = ms;
        return 'h';
      },
      clearInterval: cleared,
    });
    const stop = m.start();
    await vi.waitFor(() => expect(master).toHaveBeenCalledTimes(1));
    expect(interval).toBe(5 * 60_000);
    timer.tick?.();
    await vi.waitFor(() => expect(master).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10)); // let the previous refresh settle
    c.reportFailure();
    c.reportFailure(); // standalone
    c.reportSeen(); // online again
    await vi.waitFor(() => expect(master).toHaveBeenCalledTimes(3));
    stop();
    expect(cleared).toHaveBeenCalledWith('h');
    c.reportFailure();
    c.reportFailure();
    c.reportSeen();
    await new Promise((r) => setTimeout(r, 20));
    expect(master).toHaveBeenCalledTimes(3);
  });
});
