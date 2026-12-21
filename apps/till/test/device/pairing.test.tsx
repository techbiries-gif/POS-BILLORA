import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { foldTillState, nextSerial, type JournalEvent } from '../../src/core';
import App from '../../src/App';
import { resetBootForTests } from '../../src/boot';
import { setTillDb } from '../../src/db/instance';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { getDevice, pair } from '../../src/device/pairing';
import { clearBlockingError } from '../../src/screens/blockingError';
import { connectivity } from '../../src/sync/connectivity';
import { sealedDay } from '../../e2e/fixtures/events';

const IDENTITY = {
  tillId: 'till-1',
  storeId: 'store-1',
  businessId: 'biz-1',
  min: 'MIN-1',
  hubId: 'hub-1',
  hubOrigin: 'http://localhost:3000',
};

interface FakeOpts {
  hubEvents?: JournalEvent[];
  pairError?: { status: number; body: unknown };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** In-process stand-in for the hub's pairing/cursor/events endpoints. */
const fakeFetch = (o: FakeOpts = {}): typeof fetch => {
  const events = o.hubEvents ?? [];
  return vi.fn((input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname === '/v1/pair') {
      if (o.pairError) return Promise.resolve(json(o.pairError.status, o.pairError.body));
      return Promise.resolve(json(200, { tillToken: 'tok-1', identity: IDENTITY }));
    }
    if (url.pathname === '/v1/tills/me/cursor') {
      return Promise.resolve(
        json(200, { hubContiguousSeq: events.length, cloudAckedSeq: 0, missing: [] }),
      );
    }
    if (url.pathname === '/v1/tills/me/events') {
      const after = Number(url.searchParams.get('afterSeq'));
      const limit = Number(url.searchParams.get('limit'));
      const rest = events.filter((e) => e.seq > after);
      const page = rest.slice(0, limit);
      const last = page[page.length - 1];
      return Promise.resolve(
        json(200, { events: page, nextAfterSeq: rest.length > limit && last ? last.seq : null }),
      );
    }
    return Promise.resolve(json(404, { error: 'not_found' }));
  }) as unknown as typeof fetch;
};

let db: TillDb;
let n = 0;

beforeEach(() => {
  db = createTillDb(`pairing-${String(++n)}`);
  setTillDb(db);
  resetBootForTests();
  clearBlockingError();
});
afterEach(() => {
  connectivity.stop();
  vi.unstubAllGlobals();
  setTillDb(null);
});

describe('pair()', () => {
  it('stores the identity with the till token', async () => {
    const d = await pair('ABCDE-12345', 'Front till', { db, fetch: fakeFetch() });
    expect(d.tillToken).toBe('tok-1');
    expect(await getDevice(db)).toEqual(d);
  });

  it('restores a reinstalled device: hub holds 40 events, local empty', async () => {
    const hubEvents = sealedDay(40);
    await pair('ABCDE-12345', 'x', { db, fetch: fakeFetch({ hubEvents }) });
    const rows = await db.journal.orderBy('seq').toArray();
    expect(rows).toHaveLength(40);
    expect(await db.outbox.count()).toBe(0);
    // 39 invoices issued, so the next serial continues at 40
    expect(nextSerial(foldTillState(rows), 'invoice')).toBe(40);
  });

  it('local behind the hub is a mismatch and the device stays unpaired', async () => {
    const hubEvents = sealedDay(10);
    await db.journal.bulkAdd(hubEvents.slice(0, 4));
    await expect(
      pair('ABCDE-12345', 'x', { db, fetch: fakeFetch({ hubEvents }) }),
    ).rejects.toMatchObject({
      message: "This till's journal doesn't match the hub (local 4, hub 10) — call support",
    });
    expect(await getDevice(db)).toBeNull();
  });

  it('same seq but different hashes is a mismatch; local ahead of the hub is fine', async () => {
    const hubEvents = sealedDay(5);
    const other = sealedDay(5).map((e, i) => (i === 4 ? { ...e, hash: 'f'.repeat(64) } : e));
    await db.journal.bulkAdd(other);
    await expect(pair('ABCDE-12345', 'x', { db, fetch: fakeFetch({ hubEvents }) })).rejects.toThrow(
      /doesn't match the hub \(local 5, hub 5\)/,
    );
    await db.journal.clear();
    await db.journal.bulkAdd(sealedDay(8));
    await expect(
      pair('ABCDE-12345', 'x', { db, fetch: fakeFetch({ hubEvents }) }),
    ).resolves.toBeDefined();
  });
});

describe('App pairing flow', () => {
  const pairAs = async (code: string): Promise<ReturnType<typeof userEvent.setup>> => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('Pairing code'), code);
    await user.click(screen.getByRole('button', { name: 'Pair till' }));
    return user;
  };

  it('unpaired shows the pairing screen: code only, no PIN or till picker', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Pair this till' })).toBeInTheDocument();
    expect(screen.queryByText(/PIN/i)).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByPlaceholderText('XXXXX-XXXXX')).toHaveAttribute('autocomplete', 'off');
  });

  it('uppercases and auto-dashes the code as typed', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    render(<App />);
    await userEvent.setup().type(await screen.findByLabelText('Pairing code'), 'abcde12345xx');
    expect(screen.getByLabelText('Pairing code')).toHaveValue('ABCDE-12345');
  });

  it('a valid code stores the identity, goes to device check, then login; reboot skips pairing', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    const user = await pairAs('abcde12345');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    // login is reached; this unit test has no master data, so it shows the "download the menu" screen
    expect(
      await screen.findByRole('heading', { name: 'Connect to the hub once to download the menu' }),
    ).toBeInTheDocument();
    expect((await getDevice(db))?.tillId).toBe('till-1');
  });

  it('boots straight past pairing once paired', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    await db.device.put({ id: 'self', identity: { ...IDENTITY, tillToken: 'tok-1' } as never });
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Continue' })).toBeInTheDocument();
  });

  it('shows "Code not recognised" in an alert', async () => {
    vi.stubGlobal(
      'fetch',
      fakeFetch({ pairError: { status: 403, body: { error: 'pairing_code_invalid' } } }),
    );
    await pairAs('ZZZZZ99999');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Code not recognised'));
  });

  it('shows the expired-code message', async () => {
    vi.stubGlobal(
      'fetch',
      fakeFetch({ pairError: { status: 403, body: { error: 'pairing_code_expired' } } }),
    );
    await pairAs('ZZZZZ99999');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Code expired — ask for a new one in the back office',
      ),
    );
  });

  it('shows the rate-limit message on 429', async () => {
    vi.stubGlobal(
      'fetch',
      fakeFetch({ pairError: { status: 429, body: { error: 'too_many_attempts' } } }),
    );
    await pairAs('ZZZZZ99999');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Too many attempts — wait a minute and try again',
      ),
    );
  });

  it('a journal that is behind the hub raises the blocking error', async () => {
    const hubEvents = sealedDay(10);
    await db.journal.bulkAdd(hubEvents.slice(0, 4));
    vi.stubGlobal('fetch', fakeFetch({ hubEvents }));
    await pairAs('ABCDE-12345');
    expect(
      await screen.findByText(/doesn't match the hub \(local 4, hub 10\) — call support/),
    ).toBeInTheDocument();
  });
});
