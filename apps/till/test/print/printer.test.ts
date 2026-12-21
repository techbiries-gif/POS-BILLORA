import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sampleCarts, sampleMaster } from '@pos-base/core/testing';
import {
  buildInvoice,
  centavos,
  printDocFor,
  renderBytes,
  type BusinessId,
  type EventId,
  type Invoice,
  type JournalEvent,
  type SeriesKind,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal, type Journal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { clearBlockingError } from '../../src/screens/blockingError';
import { createPrinter, type PendingNoSale, type Printer } from '../../src/print/printer';
import type { PrintUi } from '../../src/print/printPrompts';
import type { HelperClient, HelperKnown } from '../../src/print/helperClient';
import type { HubClient } from '../../src/sync/hubClient';
import { HubError, HubUnreachable, createHubClient } from '../../src/sync/hubClient';
import type {
  HelperPrintRequest,
  HelperPrintResult,
  PrintJobStatus,
  PrintRequest,
  PrintResolveRequest,
} from '../../src/contracts';

const ana = 'user-1001' as UserId;
const master = sampleMaster();
const width = master.receiptPrinter?.width ?? 48;

let db: TillDb;
let journal: Journal;

const mkJournal = (): Journal =>
  createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date('2026-12-07T10:00:00.000Z'),
    newEventId: () => uuidv7() as EventId,
  });

const cashSale = {
  type: 'sale.completed' as const,
  actorId: ana,
  payload: (s: { next: (k: SeriesKind) => number }): { invoice: Invoice } => ({
    invoice: buildInvoice({
      cart: sampleCarts().takeOutAdoboRice,
      master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(60000) }],
      id: 'inv-1' as never,
      serialNo: s.next('invoice'),
      businessDate: '2026-12-07' as never,
      issuedAt: '2026-12-07T10:00:00.000Z' as never,
      cashierId: ana,
      training: false,
    }),
  }),
};

type ConnState = 'online' | 'standalone';

interface Rig {
  printer: Printer;
  sale: JournalEvent;
  hubPrints: PrintRequest[];
  hubResolves: Array<{ jobId: string; body: PrintResolveRequest }>;
  helperPrints: HelperPrintRequest[];
  ui: {
    askPrinted: ReturnType<typeof vi.fn>;
    askResolve: ReturnType<typeof vi.fn>;
    fault: ReturnType<typeof vi.fn>;
    preview: ReturnType<typeof vi.fn>;
  };
  setConn(s: ConnState): void;
  setHelper(s: HelperKnown): void;
  /** Queue of POST/poll answers, last one repeats. `kicked` left out = like the real hub with no late attempt:
   * true for a printed/uncertain job that was sent with the kick. */
  hubStates: Array<Omit<PrintJobStatus, 'kicked'> & { kicked?: boolean }>;
  /** Delay (fake ms) the POST takes before it answers. */
  postDelayMs: { value: number };
  /** The fake clock (ms). */
  clockNow(): number;
  helperResults: Array<HelperPrintResult['status']>;
  hubDown: { value: boolean };
  /** When set, only the POST /v1/print fails with this error (GET polling keeps working unless statusError is set). */
  printError: { value: Error | Error[] | null };
  /** When set, GET /v1/print/:jobId fails with this error. */
  statusError: { value: Error | null; clearAfter?: number };
  /** When set, the hub refuses the supervisor's resolve with this error. */
  resolveError: { value: Error | null };
  results(): Promise<JournalEvent[]>;
  events(type: JournalEvent['type']): Promise<JournalEvent[]>;
}

async function rig(opts: { conn?: ConnState; helper?: HelperKnown } = {}): Promise<Rig> {
  let conn: ConnState = opts.conn ?? 'online';
  let helperState: HelperKnown = opts.helper ?? 'present';
  const connListeners = new Set<() => void>();
  const changeListeners = new Set<(s: ConnState) => void>();
  const helperListeners = new Set<() => void>();
  const hubPrints: PrintRequest[] = [];
  const hubResolves: Rig['hubResolves'] = [];
  const helperPrints: HelperPrintRequest[] = [];
  const hubStates: Rig['hubStates'] = [];
  const kickOf = new Map<string, boolean>();
  const postDelayMs = { value: 0 };
  const helperResults: Array<HelperPrintResult['status']> = ['printed'];
  const hubDown = { value: false };
  const printError: { value: Error | Error[] | null } = { value: null };
  const statusError: { value: Error | null; clearAfter?: number } = { value: null };
  let statusCalls = 0;
  const resolveError: { value: Error | null } = { value: null };
  let clock = 0;

  const nextHubState = (jobId: string): PrintJobStatus => {
    const s = hubStates.length > 1 ? hubStates.shift() : hubStates[0];
    const base = s ?? { jobId, state: 'printed' as const };
    const sent = base.state === 'printed' || base.state === 'uncertain';
    return { ...base, jobId, kicked: base.kicked ?? (sent && kickOf.get(jobId) === true) };
  };

  const hub = {
    origin: 'http://hub',
    print: async (req: PrintRequest) => {
      kickOf.set(req.jobId, req.kickDrawer);
      if (postDelayMs.value > 0) clock += postDelayMs.value;
      // `hubDown` = connection refused: the request certainly never reached the hub.
      if (hubDown.value) throw new HubUnreachable(undefined);
      if (printError.value) {
        hubPrints.push(req); // the POST was delivered; only the reply was lost
        const e = Array.isArray(printError.value)
          ? printError.value.length > 1
            ? printError.value.shift()
            : printError.value[0]
          : printError.value;
        throw e;
      }
      hubPrints.push(req);
      return nextHubState(req.jobId);
    },
    printStatus: (jobId: string) => {
      if (hubDown.value) return Promise.reject(new HubUnreachable(undefined));
      statusCalls += 1;
      if (statusError.clearAfter !== undefined && statusCalls > statusError.clearAfter)
        statusError.value = null;
      if (statusError.value) return Promise.reject(statusError.value);
      return Promise.resolve(nextHubState(jobId));
    },
    resolvePrint: (jobId: string, body: PrintResolveRequest) => {
      if (resolveError.value) return Promise.reject(resolveError.value);
      hubResolves.push({ jobId, body });
      const state = body.action === 'not_printed' ? 'failed' : 'printed';
      const prev = hubStates[0];
      const kicked = body.action === 'mark_done' && (prev?.kicked ?? kickOf.get(jobId) === true);
      hubStates.splice(0, hubStates.length, { jobId, state, kicked }); // the hub settles the job
      return Promise.resolve<PrintJobStatus>({ jobId, state, kicked });
    },
  } as unknown as HubClient;

  const helper: HelperClient = {
    probe: () => Promise.resolve(helperState === 'unknown' ? 'absent' : helperState),
    status: () => helperState,
    subscribe: (fn) => {
      helperListeners.add(fn);
      return () => void helperListeners.delete(fn);
    },
    print: (req) => {
      helperPrints.push(req);
      const status =
        helperResults.length > 1
          ? (helperResults.shift() ?? 'printed')
          : (helperResults[0] ?? 'printed');
      return Promise.resolve({ jobId: req.jobId, status, duplicate: false });
    },
    printerStatus: () => Promise.resolve({ ok: true }),
  };

  const ui = {
    askPrinted: vi.fn<(n: string) => Promise<boolean>>(() => Promise.resolve(true)),
    askResolve: vi.fn<
      (
        n: string,
        o?: { noSale?: boolean },
      ) => Promise<'reprint' | 'mark_done' | 'not_printed' | null>
    >(() => Promise.resolve('reprint')),
    fault: vi.fn(),
    preview: vi.fn(() => Promise.resolve()),
  };

  let n = 0;
  const printer = createPrinter({
    db,
    journal,
    master: () => master,
    hub: () => hub,
    connectivity: {
      getSnapshot: () => ({ state: conn, lastSeenAt: null, clockSkewMs: null }),
      subscribe: (fn) => {
        connListeners.add(fn);
        return () => void connListeners.delete(fn);
      },
      onChange: (fn) => {
        changeListeners.add(fn);
        return () => void changeListeners.delete(fn);
      },
    },
    helper,
    ui: ui as unknown as PrintUi,
    requireSupervisorWithPin: () =>
      Promise.resolve({ supervisorId: 'user-2001' as UserId, pin: '1470' }),
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    newJobId: () => `job-${(n += 1)}`,
  });

  const [sale] = await journal.appendEvents([cashSale]);
  if (!sale) throw new Error('no sale');
  return {
    printer,
    sale,
    hubPrints,
    hubResolves,
    helperPrints,
    ui,
    hubStates,
    postDelayMs,
    clockNow: () => clock,
    helperResults,
    hubDown,
    printError,
    statusError,
    resolveError,
    setConn(s) {
      conn = s;
      for (const l of [...connListeners]) l();
      for (const l of [...changeListeners]) l(s);
    },
    setHelper(s) {
      helperState = s;
      for (const l of [...helperListeners]) l();
    },
    results: () => db.journal.where('type').equals('print.result').toArray(),
    events: (type) => db.journal.where('type').equals(type).toArray(),
  };
}

const docFor = (
  e: JournalEvent,
  reprint: boolean,
  kickDrawer = false,
): ReturnType<typeof printDocFor> =>
  printDocFor(e, { master, invoiceById: () => undefined }, { reprint, kickDrawer });

beforeEach(async () => {
  db = createTillDb(`till-${uuidv7()}`);
  clearBlockingError();
  journal = mkJournal();
  await journal.load();
});

describe('hub online', () => {
  it('posts one job whose doc equals core and records print.result via hub', async () => {
    const r = await rig();
    const out = await r.printer.printEvent(r.sale, { kickDrawer: true });
    expect(out).toBe('printed');
    expect(r.hubPrints).toHaveLength(1);
    expect(r.hubPrints[0]).toMatchObject({
      jobId: 'job-1',
      sourceEventId: r.sale.eventId,
      kickDrawer: true,
    });
    expect(r.hubPrints[0]?.doc).toEqual(docFor(r.sale, false, true));
    expect(r.helperPrints).toHaveLength(0);
    const res = await r.results();
    expect(res).toHaveLength(1);
    expect(res[0]?.payload).toEqual({
      sourceEventId: r.sale.eventId,
      jobId: 'job-1',
      via: 'hub',
      status: 'printed',
    });
  });

  it('shows the fault while the hub needs attention, then completes when paper is loaded', async () => {
    const r = await rig();
    r.hubStates.push(
      { jobId: 'x', state: 'needs_attention', fault: 'paper_out' },
      { jobId: 'x', state: 'needs_attention', fault: 'paper_out' },
      { jobId: 'x', state: 'printed' },
    );
    expect(await r.printer.printEvent(r.sale)).toBe('printed');
    expect(r.ui.fault).toHaveBeenCalledWith('Printer out of paper');
    expect(r.ui.fault).toHaveBeenLastCalledWith(null);
    expect(r.hubPrints).toHaveLength(1);
  });

  it('after 30 s of needs_attention: reported uncertain (never failed), fault stays up', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'needs_attention', fault: 'paper_out' });
    expect(await r.printer.printEvent(r.sale)).toBe('uncertain');
    expect((await r.results())[0]?.payload).toMatchObject({ via: 'hub', status: 'uncertain' });
    expect(r.ui.fault).toHaveBeenLastCalledWith('Printer out of paper');
    expect(r.hubResolves).toHaveLength(0);
  });

  it('hub uncertain: supervisor resolves with Reprint, PIN forwarded, document.reprinted recorded', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    expect(await r.printer.printEvent(r.sale)).toBe('printed');
    expect(r.hubResolves).toEqual([
      {
        jobId: 'job-1',
        body: { action: 'reprint', supervisorId: 'user-2001', supervisorPin: '1470' },
      },
    ]);
    const statuses = (await r.results()).map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['uncertain', 'printed']);
    expect(await r.events('document.reprinted')).toHaveLength(1);
  });

  it.each([
    [403, { error: 'supervisor_pin_invalid' }, /PIN/],
    [409, { error: 'source_not_synced' }, /reached the hub/],
    [409, { error: 'not_resolvable' }, /already settled/],
  ])('hub refuses the resolve (%s %j): says why, stays uncertain', async (status, body, text) => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.resolveError.value = new HubError(status, body);
    expect(await r.printer.printEvent(r.sale)).toBe('uncertain');
    expect(r.ui.fault).toHaveBeenCalledWith(expect.stringMatching(text));
    expect(r.ui.fault).not.toHaveBeenCalledWith(expect.stringMatching(/Couldn't reach/));
  });

  it('hub uncertain, supervisor cancels: stays uncertain', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce(null);
    expect(await r.printer.printEvent(r.sale)).toBe('uncertain');
    expect(r.hubResolves).toHaveLength(0);
  });
});

describe('hub reply lost after the POST was sent (never print twice)', () => {
  const lostReply = (): HubUnreachable =>
    new HubUnreachable(new DOMException('The operation timed out', 'TimeoutError'));

  it('POST times out but the hub printed it: exactly one print, helper never called, one drawer kick', async () => {
    const r = await rig();
    r.printError.value = lostReply();
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(r.helperPrints).toHaveLength(0);
    expect(r.hubPrints.every((p) => p.jobId === r.hubPrints[0]?.jobId)).toBe(true);
    const res = await r.results();
    expect(res).toHaveLength(1);
    expect((res[0]?.payload as { via: string; status: string }).via).toBe('hub');
    expect(await r.events('drawer.opened')).toHaveLength(1);
  });

  it('a 404 while the POST may still be in flight is unknown, not lost: polling goes on until the hub answers', async () => {
    const r = await rig();
    r.printError.value = lostReply();
    r.statusError.value = new HubError(404, { error: 'not_found' });
    r.statusError.clearAfter = 3; // the hub's queue catches up: three 404s, then it shows the job
    r.hubStates.splice(0, r.hubStates.length, { jobId: 'x', state: 'printed' });
    const out = r.printer.printEvent(r.sale);
    expect(await out).toBe('printed');
    expect(r.helperPrints).toHaveLength(0);
    expect(r.ui.askPrinted).not.toHaveBeenCalled();
  });

  it('POST times out and the status never answers: uncertain, "Did it print?" asked, helper never called', async () => {
    const r = await rig();
    r.printError.value = lostReply();
    r.statusError.value = lostReply();
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed'); // cashier says Yes
    expect(r.helperPrints).toHaveLength(0);
    expect(r.ui.askPrinted).toHaveBeenCalledTimes(1);
    const res = await r.results();
    expect(res.map((e) => (e.payload as { status: string }).status)).toEqual([
      'uncertain',
      'printed',
    ]);
    // The hub never answered, so the kick is unproven: the cashier's "Yes" is the evidence.
    expect((await r.events('drawer.opened')).map((e) => e.payload)).toEqual([
      { reason: 'sale', evidence: 'cashier' },
    ]);
  });

  it('POST times out and every poll is a 404 up to the deadline: still uncertain, never the helper', async () => {
    const r = await rig();
    r.printError.value = lostReply();
    r.statusError.value = new HubError(404, { error: 'not_found' });
    await r.printer.printEvent(r.sale);
    expect(r.helperPrints).toHaveLength(0);
    expect(r.ui.askPrinted).toHaveBeenCalledTimes(1);
    const res = await r.results();
    expect((res[0]?.payload as { status: string }).status).toBe('uncertain');
  });

  it('a lost reply on a no-sale slip never falls back to the helper either', async () => {
    const r = await rig();
    r.printError.value = lostReply();
    r.statusError.value = lostReply();
    r.ui.askPrinted.mockResolvedValue(false);
    await r.printer.printNoSale({
      eventId: uuidv7() as EventId,
      actorId: ana,
      payload: { reason: 'no-sale', supervisorId: 'user-2001', noSaleReason: 'change' },
    } as unknown as PendingNoSale);
    expect(r.helperPrints).toHaveLength(0);
  });

  it('a reset after send (TypeError) on both POSTs while the hub printed it: one print, helper never called', async () => {
    const r = await rig();
    const reset = (): HubUnreachable => new HubUnreachable(new TypeError('Failed to fetch'));
    r.printError.value = [reset(), reset()];
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(r.helperPrints).toHaveLength(0);
    expect(r.hubPrints.every((p) => p.jobId === r.hubPrints[0]?.jobId)).toBe(true);
    expect(await r.events('drawer.opened')).toHaveLength(1);
  });

  describe('a real hub outage while connectivity still says online', () => {
    const asNoSale = (): PendingNoSale =>
      ({
        eventId: uuidv7() as EventId,
        actorId: ana,
        payload: { reason: 'no-sale', supervisorId: 'user-2001', noSaleReason: 'change' },
      }) as unknown as PendingNoSale;

    it('never prints the original through the helper; "Did it print?" Yes records printed', async () => {
      const r = await rig();
      r.hubDown.value = true;
      r.ui.askPrinted.mockResolvedValueOnce(true);
      expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
      expect(r.helperPrints).toHaveLength(0);
      expect(r.hubPrints).toHaveLength(0);
      expect(r.ui.askPrinted).toHaveBeenCalledTimes(1);
      const statuses = (await r.results()).map((e) => (e.payload as { status: string }).status);
      expect(statuses).toEqual(['uncertain', 'printed']);
    });

    it('"No" journals document.reprinted and prints a REPRINT through the helper, no drawer kick', async () => {
      const r = await rig();
      r.hubDown.value = true;
      r.ui.askPrinted.mockResolvedValueOnce(false);
      expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
      expect(r.helperPrints).toHaveLength(1);
      expect(r.ui.askPrinted).toHaveBeenCalledTimes(1); // no second question, hub not asked again
      expect(r.helperPrints[0]?.bytesBase64).toBe(
        Buffer.from(renderBytes(docFor(r.sale, true, false), { width })).toString('base64'),
      );
      expect(await r.events('document.reprinted')).toHaveLength(1);
      expect(await r.events('drawer.opened')).toHaveLength(0);
      expect(await db.printQueue.count()).toBe(0);
    });

    it('"No" with the helper absent queues the REPRINT (no kick)', async () => {
      const r = await rig({ helper: 'absent' });
      r.hubDown.value = true;
      r.ui.askPrinted.mockResolvedValueOnce(false);
      expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('queued');
      expect(r.helperPrints).toHaveLength(0);
      expect(await r.events('document.reprinted')).toHaveLength(1);
      const rows = await db.printQueue.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ reprint: true, kickDrawer: false });
    });

    it('"No" when the helper reports failed queues the REPRINT', async () => {
      const r = await rig();
      r.hubDown.value = true;
      r.helperResults.splice(0, 1, 'failed');
      r.ui.askPrinted.mockResolvedValueOnce(false);
      expect(await r.printer.printEvent(r.sale)).toBe('queued');
      expect(r.helperPrints).toHaveLength(1);
      expect(await db.printQueue.count()).toBe(1);
    });

    it('"No" when the helper reports uncertain asks the helper "Did it print?" (not the hub)', async () => {
      const r = await rig();
      r.hubDown.value = true;
      r.helperResults.splice(0, 1, 'uncertain');
      r.ui.askPrinted.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      expect(await r.printer.printEvent(r.sale)).toBe('printed');
      expect(r.helperPrints).toHaveLength(1);
      expect(r.ui.askPrinted).toHaveBeenCalledTimes(2);
    });

    it('a pending no-sale on "No" journals nothing and prints nothing through the helper', async () => {
      const r = await rig();
      r.hubDown.value = true;
      r.ui.askPrinted.mockResolvedValueOnce(false);
      expect(await r.printer.printNoSale(asNoSale())).toBe('failed');
      expect(r.helperPrints).toHaveLength(0);
      expect(await r.events('document.reprinted')).toHaveLength(0);
      expect(await r.events('drawer.opened')).toHaveLength(0);
    });

    it('the queue flush keeps the row (same jobId) when the outcome is lost', async () => {
      const r = await rig({ conn: 'standalone', helper: 'absent' });
      await r.printer.printEvent(r.sale);
      const jobId = (await db.printQueue.toArray())[0]?.jobId;
      r.setConn('online');
      r.hubDown.value = true;
      await r.printer.flushQueue();
      const rows = await db.printQueue.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.jobId).toBe(jobId);
    });
  });

  it('standalone mode goes straight to the helper', async () => {
    const r = await rig({ conn: 'standalone' });
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(r.hubPrints).toHaveLength(0);
    expect(r.helperPrints).toHaveLength(1);
    expect(await r.events('drawer.opened')).toHaveLength(1);
  });
});

describe('hub down, helper present', () => {
  it('prints through the helper with the same bytes the hub would send', async () => {
    const r = await rig({ conn: 'standalone' });
    const out = await r.printer.printEvent(r.sale, { kickDrawer: true });
    expect(out).toBe('printed');
    expect(r.hubPrints).toHaveLength(0);
    expect(r.helperPrints).toHaveLength(1);
    const expected = Buffer.from(renderBytes(docFor(r.sale, false, true), { width })).toString(
      'base64',
    );
    expect(r.helperPrints[0]?.bytesBase64).toBe(expected);
    expect(r.helperPrints[0]?.printer).toEqual({ host: '192.168.1.50', port: 9100 });
    const res = await r.results();
    expect(res).toHaveLength(1);
    expect((res[0]?.payload as { via: string }).via).toBe('helper');
  });

  it('helper failed: queued, then flushed through the hub when it returns, printed once', async () => {
    const r = await rig({ conn: 'standalone' });
    r.helperResults.splice(0, 1, 'failed');
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('queued');
    expect(await db.printQueue.count()).toBe(1);
    expect(await r.results()).toHaveLength(0);
    expect(r.ui.preview).toHaveBeenCalledTimes(1);

    r.setConn('online');
    await r.printer.flushQueue();
    expect(r.hubPrints).toHaveLength(1);
    // flushed as an original, drawer not kicked late
    expect(r.hubPrints[0]?.doc).toEqual(docFor(r.sale, false, false));
    expect(r.hubPrints[0]?.kickDrawer).toBe(false);
    expect(await db.printQueue.count()).toBe(0);
    const res = await r.results();
    expect(res).toHaveLength(1);
    expect(res[0]?.payload).toMatchObject({
      via: 'hub',
      status: 'printed',
      sourceEventId: r.sale.eventId,
    });

    await r.printer.flushQueue();
    expect(r.hubPrints).toHaveLength(1);
  });

  it('helper uncertain: no automatic retry, prompt shown, "No" prints a REPRINT and records document.reprinted', async () => {
    const r = await rig({ conn: 'standalone' });
    r.helperResults.splice(0, 1, 'uncertain', 'printed');
    r.ui.askPrinted.mockResolvedValueOnce(false);
    const out = await r.printer.printEvent(r.sale, { kickDrawer: true });
    expect(out).toBe('printed');
    expect(r.ui.askPrinted).toHaveBeenCalledTimes(1);
    expect(r.ui.askPrinted.mock.calls[0]?.[0]).toBe('0000000001');
    expect(r.helperPrints).toHaveLength(2);
    expect(r.helperPrints[1]?.jobId).not.toBe(r.helperPrints[0]?.jobId);
    const reprintBytes = Buffer.from(renderBytes(docFor(r.sale, true), { width })).toString(
      'base64',
    );
    expect(r.helperPrints[1]?.bytesBase64).toBe(reprintBytes);
    const rep = await r.events('document.reprinted');
    expect(rep).toHaveLength(1);
    expect(rep[0]?.payload).toEqual({ sourceEventId: r.sale.eventId, documentNo: '0000000001' });
    const statuses = (await r.results()).map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['uncertain', 'printed']);
  });

  it('helper uncertain, "Yes": done, no second print', async () => {
    const r = await rig({ conn: 'standalone' });
    r.helperResults.splice(0, 1, 'uncertain');
    r.ui.askPrinted.mockResolvedValueOnce(true);
    expect(await r.printer.printEvent(r.sale)).toBe('printed');
    expect(r.helperPrints).toHaveLength(1);
    expect(await r.events('document.reprinted')).toHaveLength(0);
  });
});

describe('no printer path', () => {
  it('helper absent: queued, path is none, queue flushes via hub on reconnect', async () => {
    const r = await rig({ conn: 'standalone', helper: 'absent' });
    expect(r.printer.printPath()).toBe('none');
    expect(await r.printer.printEvent(r.sale)).toBe('queued');
    expect(r.helperPrints).toHaveLength(0);
    expect(await db.printQueue.count()).toBe(1);
    // asking again for the same document does not double-queue
    expect(await r.printer.printEvent(r.sale)).toBe('queued');
    expect(await db.printQueue.count()).toBe(1);
    r.setConn('online');
    expect(r.printer.printPath()).toBe('hub');
  });

  it('path is helper when standalone and the helper is present', async () => {
    const r = await rig({ conn: 'standalone', helper: 'present' });
    expect(r.printer.printPath()).toBe('helper');
    r.setHelper('blocked');
    expect(r.printer.printPath()).toBe('none');
  });
});

describe('drawer.opened is journaled when the kick is delivered', () => {
  const sup = 'user-2001' as UserId;
  const opens = async (r: Rig): Promise<JournalEvent[]> => r.events('drawer.opened');

  async function voidAndRefund(r: Rig): Promise<{ voided: JournalEvent; refund: JournalEvent }> {
    const invoice = (r.sale.payload as { invoice: Invoice }).invoice;
    const line = invoice.lines[0];
    if (!line) throw new Error('no line');
    const [voided, refund] = await journal.appendEvents([
      {
        type: 'invoice.voided',
        actorId: ana,
        payload: (s) => ({
          invoiceId: invoice.id,
          invoiceDocumentNo: invoice.documentNo,
          slipNo: s.next('void'),
          slipDocumentNo: '0000000001-V',
          reasonId: 'r1',
          supervisorId: sup,
          reversed: invoice.totals,
          payments: invoice.payments,
        }),
      },
      {
        type: 'refund.issued',
        actorId: ana,
        payload: (s) => ({
          originalInvoiceId: invoice.id,
          originalDocumentNo: invoice.documentNo,
          slipNo: s.next('refund'),
          slipDocumentNo: '0000000001-R',
          reasonId: 'r1',
          supervisorId: sup,
          lines: [{ lineId: line.lineId, qty: 1 }],
          refunded: invoice.totals,
          payments: invoice.payments,
        }),
      },
    ]);
    if (!voided || !refund) throw new Error('not written');
    return { voided, refund };
  }

  for (const conn of ['online', 'standalone'] as const) {
    const via = conn === 'online' ? 'hub' : 'helper';
    it(`cash sale, void and refund each journal exactly one drawer.opened via ${via}`, async () => {
      const r = await rig({ conn });
      const { voided, refund } = await voidAndRefund(r);
      expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
      expect(await opens(r)).toHaveLength(1);
      expect(await r.printer.printEvent(voided, { kickDrawer: true })).toBe('printed');
      expect(await r.printer.printEvent(refund, { kickDrawer: true })).toBe('printed');
      const all = await opens(r);
      expect(all.map((e) => e.payload)).toEqual([
        { reason: 'sale' },
        { reason: 'void', supervisorId: sup },
        { reason: 'refund', supervisorId: sup },
      ]);
    });

    it(`a print without a kick (card sale, reprint) journals no drawer.opened via ${via}`, async () => {
      const r = await rig({ conn });
      expect(await r.printer.printEvent(r.sale, { kickDrawer: false })).toBe('printed');
      expect(await r.printer.printEvent(r.sale, { reprint: true })).toBe('printed');
      expect(await opens(r)).toHaveLength(0);
    });
  }

  it('failed hub print records no open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'failed', fault: 'paper_out' });
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('failed');
    expect(await opens(r)).toHaveLength(0);
  });

  it('uncertain hub print marked printed by a supervisor records one open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce('mark_done');
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect((await opens(r)).map((e) => e.payload)).toEqual([{ reason: 'sale' }]);
  });

  it('uncertain hub print settled by a reprint records no open (the reprint never kicks)', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce('reprint');
    await r.printer.printEvent(r.sale, { kickDrawer: true });
    expect(await opens(r)).toHaveLength(0);
  });

  it('uncertain hub print left unanswered records no open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce(null);
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('uncertain');
    expect(await opens(r)).toHaveLength(0);
  });

  it('uncertain helper print answered "Yes, it printed" records one open', async () => {
    const yes = await rig({ conn: 'standalone' });
    yes.helperResults.splice(0, 1, 'uncertain');
    yes.ui.askPrinted.mockResolvedValueOnce(true);
    expect(await yes.printer.printEvent(yes.sale, { kickDrawer: true })).toBe('printed');
    expect((await opens(yes)).map((e) => e.payload)).toEqual([
      { reason: 'sale', evidence: 'cashier' },
    ]);
  });

  it('uncertain helper print answered "No" records no open (the reprint never kicks)', async () => {
    const no = await rig({ conn: 'standalone' });
    no.helperResults.splice(0, 1, 'uncertain');
    no.ui.askPrinted.mockResolvedValueOnce(false);
    await no.printer.printEvent(no.sale, { kickDrawer: true });
    expect(await opens(no)).toHaveLength(0);
  });

  it('a queued receipt records no open now and none when flushed (never kicks late)', async () => {
    const r = await rig({ conn: 'standalone' });
    r.helperResults.splice(0, 1, 'failed');
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('queued');
    expect(await opens(r)).toHaveLength(0);
    r.setConn('online');
    await r.printer.flushQueue();
    expect(r.hubPrints[0]?.kickDrawer).toBe(false);
    expect(await opens(r)).toHaveLength(0);
  });
});

describe("drawer.opened follows the hub status `kicked`, not the till's own wish", () => {
  const opens = (r: Rig): Promise<JournalEvent[]> => r.events('drawer.opened');

  it('printed with kicked:false (the hub dropped a late kick) records no open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'printed', kicked: false });
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(await opens(r)).toHaveLength(0);
    expect(await r.results()).toHaveLength(1); // the print itself is still recorded
  });

  it('printed with kicked:true records exactly one open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'printed', kicked: true });
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(await opens(r)).toHaveLength(1);
  });

  it('"Mark as printed" with kicked:false records no open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout', kicked: false });
    r.ui.askResolve.mockResolvedValueOnce('mark_done');
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
    expect(await opens(r)).toHaveLength(0);
  });

  describe('POST accepted, then the job is gone (404) and the cashier answers "Yes, it printed"', () => {
    const lostJob = async (
      after: PrintJobStatus['state'] | null,
      kicked: boolean,
    ): Promise<Rig> => {
      const r = await rig();
      r.hubStates.push({ jobId: 'x', state: 'queued' }); // the POST answer
      if (after !== null) r.hubStates.push({ jobId: 'x', state: after, kicked });
      r.statusError.value = new HubError(404, { error: 'not_found' });
      r.statusError.clearAfter = after === null ? 1000 : 1; // the first poll says lost; the one read may work
      r.ui.askPrinted.mockResolvedValueOnce(true);
      expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('printed');
      return r;
    };

    it('the hub status says kicked: one open', async () => {
      expect(await opens(await lostJob('printed', true))).toHaveLength(1);
    });
    it('the hub status says not kicked: no open', async () => {
      expect(await opens(await lostJob('printed', false))).toHaveLength(0);
    });
    it('the status cannot be read: the cashier-confirmed open is journaled, marked as such', async () => {
      const found = await opens(await lostJob(null, false));
      expect(found).toHaveLength(1);
      expect(found[0]?.payload).toEqual({ reason: 'sale', evidence: 'cashier' });
    });
    it('the status says kicked: the open carries no cashier marker', async () => {
      const [open] = await opens(await lostJob('printed', true));
      expect(open?.payload).toEqual({ reason: 'sale' });
    });
  });

  it('the deadline runs from before the first POST: a 20 s POST leaves 10 s of polling, not 30', async () => {
    const r = await rig();
    r.postDelayMs.value = 20_000;
    r.hubStates.push({ jobId: 'x', state: 'needs_attention', fault: 'paper_out' });
    expect(await r.printer.printEvent(r.sale, { kickDrawer: true })).toBe('uncertain');
    expect(r.clockNow()).toBeLessThan(30_000 + 2_000); // 30 s total (plus one poll step), never 50 s
    expect(await opens(r)).toHaveLength(0);
  });
});

describe('printNoSale: slip first, drawer.opened only once the print is confirmed', () => {
  const sup = 'user-2001' as UserId;
  const pending = (): PendingNoSale => ({
    eventId: 'ev-nosale-1' as EventId,
    actorId: ana,
    payload: {
      reason: 'no-sale',
      supervisorId: sup,
      noSaleReason: 'change',
      slipAt: '2026-12-07T09:59:30.000Z' as never,
    },
  });
  const opens = (r: Rig): Promise<JournalEvent[]> => r.events('drawer.opened');

  const checkJournaledSlip = async (
    r: Rig,
    sent: ReturnType<typeof printDocFor>,
  ): Promise<void> => {
    const [open] = await opens(r);
    expect(open?.eventId).toBe('ev-nosale-1'); // the pre-allocated id
    expect(open?.payload).toEqual(pending().payload); // exactly the payload that was printed
    const [res] = await r.results();
    expect((res?.payload as { sourceEventId: string }).sourceEventId).toBe('ev-nosale-1');
    // What went to the printer is core's rendering of the journaled event, byte for byte.
    if (!open) throw new Error('no open');
    expect(renderBytes(sent, { width })).toEqual(renderBytes(docFor(open, false, true), { width }));
  };

  it('hub: prints the slip with the kick, then journals print.result + drawer.opened', async () => {
    const r = await rig();
    expect(await r.printer.printNoSale(pending())).toBe('printed');
    expect(r.hubPrints).toHaveLength(1);
    expect(r.hubPrints[0]).toMatchObject({ sourceEventId: 'ev-nosale-1', kickDrawer: true });
    expect(JSON.stringify(r.hubPrints[0]?.doc)).toContain('THIS IS NOT AN OFFICIAL RECEIPT');
    await checkJournaledSlip(r, r.hubPrints[0]?.doc ?? []);
  });

  it('helper (hub down): same slip bytes, same journaling', async () => {
    const r = await rig({ conn: 'standalone' });
    expect(await r.printer.printNoSale(pending())).toBe('printed');
    expect(r.helperPrints).toHaveLength(1);
    const [open] = await opens(r);
    if (!open) throw new Error('no open');
    expect(r.helperPrints[0]?.bytesBase64).toBe(
      Buffer.from(renderBytes(docFor(open, false, true), { width })).toString('base64'),
    );
    expect(await r.printer.queuedCount()).toBe(0);
  });

  it('failed print journals nothing and is not queued', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'failed', fault: 'paper_out' });
    expect(await r.printer.printNoSale(pending())).toBe('failed');
    expect(await opens(r)).toHaveLength(0);
    expect(await r.results()).toHaveLength(0);
    expect(await r.printer.queuedCount()).toBe(0);
  });

  it('no printer path: failed, not queued, no late kick, nothing journaled', async () => {
    const r = await rig({ conn: 'standalone', helper: 'absent' });
    expect(await r.printer.printNoSale(pending())).toBe('failed');
    expect(await r.printer.queuedCount()).toBe(0);
    expect(await opens(r)).toHaveLength(0);
  });

  it('uncertain hub print marked printed by a supervisor journals the open', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce('mark_done');
    expect(await r.printer.printNoSale(pending())).toBe('printed');
    expect((await opens(r)).map((e) => e.payload)).toEqual([pending().payload]);
    expect((await r.results()).map((e) => (e.payload as { status: string }).status)).toEqual([
      'printed',
    ]);
  });

  it('uncertain hub print: reprint is refused for a no-sale, nothing journaled', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce('reprint');
    expect(await r.printer.printNoSale(pending())).toBe('uncertain');
    expect(r.hubResolves).toHaveLength(0);
    expect(await opens(r)).toHaveLength(0);
    expect(await r.events('document.reprinted')).toHaveLength(0);
  });

  it('uncertain hub print answered "No, it didn\'t print": the hub job is closed, nothing journaled', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce('not_printed');
    expect(await r.printer.printNoSale(pending())).toBe('failed');
    expect(r.ui.askResolve).toHaveBeenCalledWith(expect.any(String), { noSale: true });
    expect(r.hubResolves).toEqual([
      {
        jobId: expect.any(String),
        body: { action: 'not_printed', supervisorId: 'user-2001', supervisorPin: '1470' },
      },
    ]);
    expect(r.hubPrints).toHaveLength(1); // no reprint
    expect(await opens(r)).toHaveLength(0);
    expect(await r.results()).toHaveLength(0);
    expect(await r.events('document.reprinted')).toHaveLength(0);
  });

  it('uncertain hub print left unanswered journals nothing', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout' });
    r.ui.askResolve.mockResolvedValueOnce(null);
    expect(await r.printer.printNoSale(pending())).toBe('uncertain');
    expect(await opens(r)).toHaveLength(0);
  });

  it('uncertain helper print answered "Yes" journals the open, marked cashier-confirmed', async () => {
    const yes = await rig({ conn: 'standalone' });
    yes.helperResults.splice(0, 1, 'uncertain');
    yes.ui.askPrinted.mockResolvedValueOnce(true);
    expect(await yes.printer.printNoSale(pending())).toBe('printed');
    const found = await opens(yes);
    expect(found).toHaveLength(1);
    expect(found[0]?.payload).toEqual({ ...pending().payload, evidence: 'cashier' });
  });

  it('hub reply lost, hub status unreadable, cashier says "Yes": the open is journaled with cashier evidence', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'queued' });
    r.statusError.value = new HubError(404, { error: 'not_found' });
    r.ui.askPrinted.mockResolvedValueOnce(true);
    expect(await r.printer.printNoSale(pending())).toBe('printed');
    const [open] = await opens(r);
    expect(open?.eventId).toBe('ev-nosale-1');
    expect(open?.payload).toEqual({ ...pending().payload, evidence: 'cashier' });
    const res = await r.results();
    expect(res.map((e) => (e.payload as { status: string }).status)).toEqual(['printed']);
  });

  it('printed with kicked:false (late attempt): not reported opened, no open and no print.result', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'printed', kicked: false });
    expect(await r.printer.printNoSale(pending())).toBe('failed');
    expect(await opens(r)).toHaveLength(0);
    expect(await r.results()).toHaveLength(0); // never a print.result without its drawer.opened
    expect(r.ui.fault).toHaveBeenLastCalledWith(expect.stringContaining("didn't open"));
  });

  it('"Mark as printed" with kicked:false on a no-sale: not opened, nothing journaled', async () => {
    const r = await rig();
    r.hubStates.push({ jobId: 'x', state: 'uncertain', fault: 'timeout', kicked: false });
    r.ui.askResolve.mockResolvedValueOnce('mark_done');
    expect(await r.printer.printNoSale(pending())).toBe('failed');
    expect(await opens(r)).toHaveLength(0);
    expect(await r.results()).toHaveLength(0);
  });

  it('uncertain helper print answered "No" journals nothing and does not retry', async () => {
    const no = await rig({ conn: 'standalone' });
    no.helperResults.splice(0, 1, 'uncertain');
    no.ui.askPrinted.mockResolvedValueOnce(false);
    expect(await no.printer.printNoSale(pending())).toBe('failed');
    expect(no.helperPrints).toHaveLength(1);
    expect(await opens(no)).toHaveLength(0);
    expect(await no.events('document.reprinted')).toHaveLength(0);
  });
});

describe('real hub client: a fetch TypeError after the request was sent', () => {
  it('both POSTs reject with TypeError, the hub printed it: one print, the helper is never called', async () => {
    let clock = 0;
    const calls: string[] = [];
    const fetchFn = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${String(url)}`);
      if (method === 'POST') return Promise.reject(new TypeError('Failed to fetch'));
      const jobId = String(url).split('/').pop() ?? '';
      return Promise.resolve(
        new Response(JSON.stringify({ jobId, state: 'printed' }), { status: 200 }),
      );
    });
    const hub = createHubClient('http://hub', 'tok', {
      fetch: fetchFn as unknown as typeof fetch,
      hooks: { onSeen: () => undefined, onFailure: () => undefined },
    });
    const helperPrints: HelperPrintRequest[] = [];
    const helper: HelperClient = {
      probe: () => Promise.resolve('present'),
      status: () => 'present',
      subscribe: () => () => undefined,
      print: (req) => {
        helperPrints.push(req);
        return Promise.resolve({ jobId: req.jobId, status: 'printed', duplicate: false });
      },
      printerStatus: () => Promise.resolve({ ok: true }),
    };
    const ui = {
      askPrinted: vi.fn(() => Promise.resolve(true)),
      askResolve: vi.fn(() => Promise.resolve('reprint')),
      fault: vi.fn(),
      preview: vi.fn(() => Promise.resolve()),
    };
    const printer = createPrinter({
      db,
      journal,
      master: () => master,
      hub: () => hub,
      connectivity: {
        getSnapshot: () => ({ state: 'online', lastSeenAt: null, clockSkewMs: null }),
        subscribe: () => () => undefined,
        onChange: () => () => undefined,
      },
      helper,
      ui: ui as unknown as PrintUi,
      requireSupervisorWithPin: () =>
        Promise.resolve({ supervisorId: 'user-2001' as UserId, pin: '1470' }),
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      newJobId: () => 'job-real-1',
    });
    const [sale] = await journal.appendEvents([cashSale]);
    if (!sale) throw new Error('no sale');
    expect(await printer.printEvent(sale, { kickDrawer: true })).toBe('printed');
    expect(helperPrints).toHaveLength(0);
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(2);
    expect(calls.some((c) => c.startsWith('GET') && c.endsWith('/v1/print/job-real-1'))).toBe(true);
  });
});

describe('real hub client: the `kicked` field', () => {
  const clientFor = (body: object): HubClient =>
    createHubClient('http://hub', 'tok', {
      fetch: (() =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))) as typeof fetch,
      hooks: { onSeen: () => undefined, onFailure: () => undefined },
    });
  const jobId = '00000000-0000-4000-8000-000000000001';

  it('passes the hub kicked flag through', async () => {
    const s = await clientFor({ jobId, state: 'printed', kicked: true }).printStatus(jobId);
    expect(s.kicked).toBe(true);
  });

  it('an older hub that omits it reads as NOT kicked (never an unproven open)', async () => {
    const s = await clientFor({ jobId, state: 'printed' }).printStatus(jobId);
    expect(s.kicked).toBe(false);
  });
});
