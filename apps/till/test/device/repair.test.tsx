import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { JournalEvent } from '../../src/core';
import { setTillDb } from '../../src/db/instance';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { getDevice, pairErrorMessage, repair } from '../../src/device/pairing';
import {
  buildResumeChain,
  clearNeedsRepair,
  countUnsentSales,
  flagNeedsRepair,
  getNeedsRepair,
  loadNeedsRepair,
  resetRepairForTests,
} from '../../src/device/repair';
import { RepairScreen, unsentSentence } from '../../src/screens/RepairScreen';
import { createConnectivity } from '../../src/sync/connectivity';
import { createHubClient, HubError, type HubClient } from '../../src/sync/hubClient';
import { createOutbox } from '../../src/sync/outbox';
import { setMasterData } from '../../src/sync/masterData';
import { sealedDay } from '../../e2e/fixtures/events';

const IDENTITY = {
  tillId: 'till-1',
  storeId: 'store-1',
  businessId: 'biz-1',
  min: 'MIN-1',
  hubId: 'hub-1',
  hubOrigin: 'http://localhost:3000',
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let db: TillDb;
let n = 0;
let chain: JournalEvent[];

/** Local till: 6 events (1 shift + 5 sales); the hub has 1..3; the outbox holds 4..6 (2 sales... see below). */
const seedLocal = async (hubHas = 3): Promise<void> => {
  chain = sealedDay(6);
  await db.journal.bulkAdd(chain);
  await db.outbox.bulkAdd(
    chain
      .filter((e) => e.seq > hubHas)
      .map((e) => ({ seq: e.seq, eventId: e.eventId, attempts: 2, lastError: 'x' })),
  );
  await db.device.put({ id: 'self', identity: { ...IDENTITY, tillToken: 'old-token' } as never });
};

interface FakeHubOpts {
  pairStatus?: number;
  pairBody?: unknown;
  hubHas?: number;
  identity?: typeof IDENTITY;
}
const fakeFetch = (o: FakeHubOpts = {}): { fetch: typeof fetch; pairBodies: unknown[] } => {
  const pairBodies: unknown[] = [];
  const hubHas = o.hubHas ?? 3;
  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname === '/v1/pair') {
      pairBodies.push(JSON.parse(String(init?.body)));
      if (o.pairStatus !== undefined) return Promise.resolve(json(o.pairStatus, o.pairBody));
      return Promise.resolve(
        json(200, { tillToken: 'new-token', identity: o.identity ?? IDENTITY }),
      );
    }
    if (url.pathname === '/v1/tills/me/cursor') {
      return Promise.resolve(
        json(200, { hubContiguousSeq: hubHas, cloudAckedSeq: 0, missing: [] }),
      );
    }
    if (url.pathname === '/v1/tills/me/events') {
      const after = Number(url.searchParams.get('afterSeq'));
      const page = chain.filter((e) => e.seq > after).slice(0, 1);
      return Promise.resolve(json(200, { events: page, nextAfterSeq: null }));
    }
    return Promise.resolve(json(404, { error: 'not_found' }));
  });
  return { fetch: f as unknown as typeof fetch, pairBodies };
};

beforeEach(() => {
  db = createTillDb(`repair-${String(++n)}`);
  setTillDb(db);
  resetRepairForTests();
});
afterEach(() => {
  setTillDb(null);
  setMasterData(null);
  resetRepairForTests();
});

describe('needs re-pair flag', () => {
  it('is persisted on the device row and survives a reload', async () => {
    await seedLocal();
    await flagNeedsRepair(db);
    expect(getNeedsRepair()).toBe(true);
    resetRepairForTests();
    expect(getNeedsRepair()).toBe(false);
    expect(await loadNeedsRepair(db)).toBe(true);
    expect(getNeedsRepair()).toBe(true);
  });

  it('an authenticated 401 till_revoked / 403 wrong_till / 401 unauthorized fires the hook', async () => {
    const seen: string[] = [];
    const respond = (status: number, body: unknown) =>
      createHubClient('http://hub', 'a'.repeat(32), {
        fetch: (() => Promise.resolve(json(status, body))) as typeof fetch,
        hooks: {
          onSeen: () => undefined,
          onFailure: () => undefined,
          onAuthRejected: (k) => seen.push(k),
        },
      });
    await respond(401, { error: 'till_revoked' })
      .cursor()
      .catch(() => undefined);
    await respond(403, { error: 'wrong_till' })
      .master()
      .catch(() => undefined);
    await respond(401, { error: 'unauthorized' })
      .printStatus('j')
      .catch(() => undefined);
    await respond(403, { error: 'supervisor_pin_invalid' })
      .printStatus('j')
      .catch(() => undefined);
    await respond(500, { error: 'boom' })
      .cursor()
      .catch(() => undefined);
    expect(seen).toEqual(['revoked', 'wrong_till', 'unauthorized']);
  });

  it('pairing (unauthenticated) never fires the hook', async () => {
    const seen: string[] = [];
    const c = createHubClient('http://hub', null, {
      fetch: (() => Promise.resolve(json(401, { error: 'unauthorized' }))) as typeof fetch,
      hooks: {
        onSeen: () => undefined,
        onFailure: () => undefined,
        onAuthRejected: (k) => seen.push(k),
      },
    });
    await c.time().catch(() => undefined);
    expect(seen).toEqual([]);
  });
});

describe('outbox while the till needs a re-pair', () => {
  const make = (client: Partial<HubClient>, flag: { v: boolean }, timers: number[]) =>
    createOutbox({
      db,
      client: () => client as HubClient,
      connectivity: createConnectivity(),
      needsRepair: () => flag.v,
      onNeedsRepair: () => {
        flag.v = true;
      },
      setTimeout: (_fn, ms) => {
        timers.push(ms);
        return 1;
      },
      clearTimeout: () => undefined,
    });

  it('a revoked answer stops the loop (no retry timer) and keeps every row and event', async () => {
    await seedLocal();
    const flag = { v: false };
    const timers: number[] = [];
    let posts = 0;
    const ob = make(
      {
        postEvents: () => {
          posts += 1;
          return Promise.reject(new HubError(401, { error: 'till_revoked' }));
        },
      },
      flag,
      timers,
    );
    const r = await ob.runOnce();
    expect(r.status).toBe('needs_repair');
    expect(flag.v).toBe(true);
    expect((await ob.runOnce()).status).toBe('needs_repair');
    expect(posts).toBe(1); // the second run did not even call the hub
    expect(await db.outbox.count()).toBe(3);
    expect(await db.journal.count()).toBe(6);
    const stop = ob.start();
    await vi.waitFor(() => expect(posts).toBe(1));
    expect(timers).toEqual([0]); // only the initial wake; no backoff retry scheduled
    stop();
  });

  it('wrong_till and unauthorized also stop it', async () => {
    await seedLocal();
    for (const [status, body] of [
      [403, { error: 'wrong_till' }],
      [401, { error: 'unauthorized' }],
    ] as const) {
      const flag = { v: false };
      const ob = make({ postEvents: () => Promise.reject(new HubError(status, body)) }, flag, []);
      expect((await ob.runOnce()).status).toBe('needs_repair');
      expect(flag.v).toBe(true);
    }
    expect(await db.outbox.count()).toBe(3);
  });
});

describe('resume chain and unsent sales', () => {
  it('chain runs from the last acknowledged event to the last seq', async () => {
    await seedLocal(3);
    const c = await buildResumeChain(db);
    expect(c).toEqual(chain.filter((e) => e.seq >= 3).map((e) => ({ seq: e.seq, hash: e.hash })));
  });

  it('outbox empty: just the last event; journal empty: []; nothing acknowledged: from seq 1', async () => {
    await seedLocal(6);
    expect(await buildResumeChain(db)).toEqual([{ seq: 6, hash: chain[5]?.hash }]);
    await db.outbox.clear();
    await db.journal.clear();
    expect(await buildResumeChain(db)).toEqual([]);
    await seedLocal(0);
    const c = await buildResumeChain(db);
    expect(c).not.toBe('too_long');
    expect((c as Array<{ seq: number }>)[0]?.seq).toBe(1);
  });

  it('counts sale invoices only', async () => {
    await seedLocal(0); // outbox 1..6: 1 shift + 5 sales
    expect(await countUnsentSales(db)).toBe(5);
  });

  it('does not count training sales', async () => {
    await seedLocal(0);
    const sale = chain.find((e) => e.type === 'sale.completed');
    if (sale === undefined) throw new Error('fixture has no sale');
    await db.journal.put({ ...sale, training: true });
    expect(await countUnsentSales(db)).toBe(4);
  });
});

describe('RepairScreen', () => {
  it('shows the approved copy with the till name and the plural sale count', async () => {
    await seedLocal(3); // outbox 4..6 = 3 sales
    setMasterData({
      get: () => ({ till: { name: 'Till 2' } }) as never,
      subscribe: () => () => undefined,
      load: () => Promise.resolve(null),
      refresh: () => Promise.resolve(),
      start: () => () => undefined,
    });
    render(<RepairScreen />);
    expect(
      screen.getByRole('heading', { name: 'This till needs to be paired again' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        'The store hub no longer recognises Till 2 (it was removed or replaced in the back office). 3 sales on this till have not reached the hub yet; they are kept safely and will send once the till is paired.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Ask a manager for a new pairing code from the back office.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair till' })).toBeDisabled();
  });

  it('singular, and nothing about sales when none are waiting', () => {
    expect(unsentSentence(1)).toContain(
      '1 sale on this till has not reached the hub yet; it is kept',
    );
    expect(unsentSentence(0)).toBe('');
  });

  it('falls back to "this till" without master data', async () => {
    await seedLocal(6);
    render(<RepairScreen />);
    expect(
      screen.getByText(/^The store hub no longer recognises this till \(it was removed/),
    ).toBeInTheDocument();
  });

  it('formats the code and shows the wrong-till error inline', async () => {
    await seedLocal(3);
    const { fetch: f } = fakeFetch({
      pairStatus: 403,
      pairBody: { error: 'pairing_code_wrong_till' },
    });
    vi.stubGlobal('fetch', f);
    const user = userEvent.setup();
    render(<RepairScreen />);
    await user.type(screen.getByLabelText('Pairing code'), 'abcde12345xx');
    expect(screen.getByLabelText('Pairing code')).toHaveValue('ABCDE-12345');
    await user.click(screen.getByRole('button', { name: 'Pair till' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This code is for a different till — ask for a code for this till in the back office',
      ),
    );
    vi.unstubAllGlobals();
  });
});

describe('repair()', () => {
  it('success: sends the resume chain, keeps journal and outbox, stores the new token, clears the flag', async () => {
    await seedLocal(3);
    await flagNeedsRepair(db);
    const { fetch: f, pairBodies } = fakeFetch({ hubHas: 3 });
    const before = await db.journal.toArray();
    const d = await repair('ABCDE-12345', 'Till', { db, fetch: f });
    expect(d.tillToken).toBe('new-token');
    expect(pairBodies[0]).toMatchObject({
      pairingCode: 'ABCDE-12345',
      resume: { tillId: 'till-1', chain: [{ seq: 3 }, { seq: 4 }, { seq: 5 }, { seq: 6 }] },
    });
    const row = await db.device.get('self');
    expect(row?.identity?.tillToken).toBe('new-token');
    expect(row?.needsRepair).toBeUndefined(); // persisted flag dropped
    expect(await db.journal.toArray()).toEqual(before); // never rewritten
    expect(await db.outbox.count()).toBe(3); // still waiting to send
    clearNeedsRepair();
    expect(getNeedsRepair()).toBe(false);
  });

  it('drains the outbox after the flag clears (outbox restarts under the new token)', async () => {
    await seedLocal(3);
    const flag = { v: true };
    const subs = new Set<() => void>();
    const sent: number[][] = [];
    const ob = createOutbox({
      db,
      client: () =>
        ({
          postEvents: (evs: JournalEvent[]) => {
            sent.push(evs.map((e) => e.seq));
            return Promise.resolve({
              results: evs.map((e) => ({ eventId: e.eventId, status: 'stored' as const })),
              cursor: { hubContiguousSeq: 6, cloudAckedSeq: 0, missing: [] },
            });
          },
        }) as unknown as HubClient,
      connectivity: createConnectivity(),
      needsRepair: () => flag.v,
      needsRepairSubscribe: (l) => {
        subs.add(l);
        return () => subs.delete(l);
      },
    });
    const stop = ob.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]); // blocked: nothing sent
    flag.v = false;
    subs.forEach((l) => l());
    await vi.waitFor(() => expect(sent).toEqual([[4, 5, 6]]));
    await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0));
    expect(await db.journal.count()).toBe(6);
    stop();
  });

  it('refuses to store a token for a different till or MIN', async () => {
    await seedLocal(3);
    const { fetch: other } = fakeFetch({ identity: { ...IDENTITY, tillId: 'till-2' } });
    await expect(repair('ABCDE-12345', 'x', { db, fetch: other })).rejects.toThrow(
      /different till/,
    );
    const { fetch: minChanged } = fakeFetch({ identity: { ...IDENTITY, min: 'MIN-9' } });
    await expect(repair('ABCDE-12345', 'x', { db, fetch: minChanged })).rejects.toThrow(
      /different till/,
    );
    expect((await getDevice(db))?.tillToken).toBe('old-token');
  });

  it('journal_mismatch from the hub leaves the old identity in place', async () => {
    await seedLocal(3);
    const { fetch: f } = fakeFetch({ pairStatus: 409, pairBody: { error: 'journal_mismatch' } });
    const err: unknown = await repair('ABCDE-12345', 'x', { db, fetch: f }).catch(
      (e: unknown) => e,
    );
    expect(pairErrorMessage(err)).toBe("This till's records don't match the hub — call support");
    expect((await getDevice(db))?.tillToken).toBe('old-token');
  });

  it('error messages for the two new hub errors', () => {
    expect(pairErrorMessage(new HubError(403, { error: 'pairing_code_wrong_till' }))).toBe(
      'This code is for a different till — ask for a code for this till in the back office',
    );
    expect(pairErrorMessage(new HubError(409, { error: 'journal_mismatch' }))).toBe(
      "This till's records don't match the hub — call support",
    );
  });
});
