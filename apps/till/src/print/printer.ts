/**
 * Printing service. `printEvent(event, opts)` turns a journal event into a document with core's
 * `printDocFor` and gets it onto paper by the first path that works:
 *
 *  1. Hub online      POST /v1/print, poll up to 30 s. needs_attention shows the fault and keeps polling.
 *                     uncertain -> supervisor resolves (Reprint / Mark as printed) with PIN forwarded to the hub.
 *                     After 30 s of needs_attention the attempt is reported `failed` (and recorded); the hub job
 *                     keeps its jobId, so nothing prints twice from our side.
 *     Every POST failure (refused, reset, timeout, 5xx) counts as "may have reached the hub" (a browser
 *     cannot tell a refused connection from a reset one): the till keeps polling GET /v1/print/:jobId to
 *     the deadline (a 404 is "unknown" then) and, if still unknown, treats the job as `uncertain`
 *     ("Did the invoice print?"). It NEVER falls back to the helper for the original after a hub POST.
 *     "No, it did not print" journals `document.reprinted` and prints a REPRINT (no drawer kick) straight
 *     through the helper (not the hub again); helper absent/failed -> queued as a reprint.
 *  2. Standalone      connectivity said standalone BEFORE the first attempt (or there is no hub client) ->
 *                     print helper: bytes = renderBytes(doc), POST loopback. failed (nothing sent) -> queue;
 *                     uncertain (some bytes sent) -> NEVER auto-retry: ask "Did the invoice print?";
 *                     Yes -> done, No -> `document.reprinted` + a REPRINT doc (new jobId).
 *  3. Neither         row in `printQueue` + on-screen ReceiptPreview; flushed through the hub when it returns,
 *                     as an original (nothing printed) and WITHOUT a late drawer kick.
 *
 * Drawer: `drawer.opened` (reason sale/void/refund, plus the void/refund's supervisorId) is journaled in the
 * same append as the `print.result` of a job that carried `kickDrawer` and was confirmed `printed` by the
 * hub or the helper - on both paths, so it also works with the hub down. A failed or timed-out print records
 * NO open. An uncertain print records the open only when it is settled as printed (cashier "Yes" to "Did it print?", or a
 * supervisor's "Mark as printed"), since the kick travelled with that job; settled by a reprint (never kicks),
 * or still unanswered, it records NO open. A queued flush never kicks late, so it records none either.
 *
 * No sale: `printNoSale(pending)` prints the "NO SALE" slip (with the kick) BEFORE its `drawer.opened` exists.
 * The would-be payload (slip time included) and an event id are fixed first, the slip is printed from that
 * exact payload (core `printDocFor`, same code that renders the journaled event), and only a confirmed print
 * seals that same payload with that same id, in the same append as the `print.result`. A pending no-sale
 * journals nothing on failure/uncertain (there is no source event to point at), is never queued, and cannot
 * be reprinted (the cashier presses No sale again).
 *
 * Every outcome except `queued` appends `print.result { sourceEventId, jobId, via, status }`
 * (actorId = opts.actorId, else the source event's actor). A helper/hub `uncertain` is recorded as soon as it
 * is observed, followed by the final result once the question is answered.
 *
 * Reading documents use documentNo `X-<readingNo>` / `Z-<zCounter>`; slips use their slipDocumentNo.
 * A deliberate reprint requested by a caller (opts.reprint) is NOT recorded here: the caller appends
 * `document.reprinted` (only the "No, it did not print" path appends it on its own).
 */
import { useSyncExternalStore } from 'react';
import {
  printDocFor,
  renderBytes,
  type EventId,
  type Invoice,
  type JournalEvent,
  type MasterDataSnapshot,
  type PayloadByType,
  type PrintDoc,
  type UserId,
} from '../core';
import { PRINT_KICK_DEADLINE_MS, type PrintJobStatus } from '../contracts';
import { tillDb } from '../db/instance';
import { journal as defaultJournal, type Journal } from '../db/journal';
import type { PrintQueueRow, TillDb } from '../db/schema';
import { getMasterData } from '../sync/masterData';
import { connectivity as defaultConnectivity, type Connectivity } from '../sync/connectivity';
import { HubError, HubUnreachable, hubClient, type HubClient } from '../sync/hubClient';
import { requireSupervisorWithPin as defaultRequireSupervisorWithPin } from '../auth/supervisor';
import { uuidv7 } from '../ids';
import {
  helperClient as defaultHelper,
  setMinHelperVersion,
  startHelperProbe,
  toBase64,
  type HelperClient,
} from './helperClient';
import { faultText, printPrompts, type PrintUi } from './printPrompts';

export type PrintOutcome = 'printed' | 'queued' | 'failed' | 'uncertain';
export type PrintPath = 'hub' | 'helper' | 'none';

/** A no-sale open that has been decided but not journaled yet (see `printNoSale`). */
export interface PendingNoSale {
  eventId: EventId;
  actorId: UserId;
  payload: PayloadByType['drawer.opened'];
}

export interface PrintOptions {
  reprint?: boolean;
  kickDrawer?: boolean;
  /** Who is printing (recorded on print.result / document.reprinted); default: the event's own actor. */
  actorId?: UserId;
  /**
   * The original invoice for a void/refund slip when it is NOT in this till's journal (a refund of
   * another till's invoice). Kept on a queued row so a late flush can still render the slip.
   */
  originalInvoice?: Invoice;
}

export const HUB_POLL_MS = 500;
export const HUB_DEADLINE_MS = PRINT_KICK_DEADLINE_MS;

export interface PrinterDeps {
  db: TillDb;
  /** Only `appendEvents` is used. */
  journal: Pick<Journal, 'appendEvents'>;
  master: () => MasterDataSnapshot | null;
  hub: () => HubClient | null;
  connectivity: Pick<Connectivity, 'getSnapshot' | 'subscribe' | 'onChange'>;
  helper: HelperClient;
  ui: PrintUi;
  requireSupervisorWithPin: (
    reason: string,
  ) => Promise<{ supervisorId: UserId; pin: string } | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  newJobId?: () => string;
}

export interface Printer {
  printEvent(event: JournalEvent, opts?: PrintOptions): Promise<PrintOutcome>;
  /** Print the NO SALE slip + kick; `print.result` + `drawer.opened` are journaled only once it is confirmed. */
  printNoSale(pending: PendingNoSale): Promise<PrintOutcome>;
  /** Print the NO SALE slip + kick; journals `print.result` + `drawer.opened` only once the print is confirmed. */
  printNoSale(pending: PendingNoSale): Promise<PrintOutcome>;
  /** Send queued documents through the hub (no-op unless online). Safe to call repeatedly. */
  flushQueue(): Promise<void>;
  queuedCount(): Promise<number>;
  printPath(): PrintPath;
  subscribePath(fn: () => void): () => void;
}

interface QueueRow extends PrintQueueRow {
  jobId: string;
  sourceEventId: string;
  reprint: boolean;
  kickDrawer: boolean;
  createdAt: string;
}

const asQueueRow = (r: PrintQueueRow): QueueRow | null => {
  const { sourceEventId, reprint, kickDrawer, createdAt } = r;
  return typeof sourceEventId === 'string' &&
    typeof reprint === 'boolean' &&
    typeof kickDrawer === 'boolean' &&
    typeof createdAt === 'string'
    ? { ...r, jobId: r.jobId, sourceEventId, reprint, kickDrawer, createdAt }
    : null;
};

/** The number printed on the document (used in prompts and document.reprinted). */
export function documentNoOf(e: JournalEvent): string {
  switch (e.type) {
    case 'sale.completed':
      return e.payload.invoice.documentNo;
    case 'invoice.voided':
    case 'refund.issued':
      return e.payload.slipDocumentNo;
    case 'reading.x':
      return `X-${e.payload.reading.readingNo}`;
    case 'reading.z':
      return `Z-${e.payload.reading.zCounter}`;
    case 'drawer.opened':
      return e.payload.reason === 'no-sale' ? 'No sale' : e.eventId;
    default:
      return e.eventId;
  }
}

type HubResult =
  | { kind: 'printed'; kicked: boolean }
  | { kind: 'failed'; fault?: PrintJobStatus['fault'] }
  | { kind: 'uncertain' }
  | { kind: 'timeout'; fault?: PrintJobStatus['fault'] }
  /** the job may be at the hub but we could not see it (reply lost, 404, no answer by the deadline): unknown */
  | { kind: 'lost' };

/** What to tell the cashier when the hub refuses (or cannot be reached for) a supervisor's resolve. */
function resolveFailureText(e: unknown): string {
  if (e instanceof HubError) {
    const code = (e.body as { error?: unknown } | null)?.error;
    if (e.status === 403 && code === 'supervisor_pin_invalid')
      return "The hub didn't accept that supervisor PIN — try again";
    if (e.status === 409 && code === 'source_not_synced')
      return "This sale hasn't reached the hub yet — try again in a moment";
    if (e.status === 409)
      return "The hub can't resolve this print (already settled or not reprintable) — check the printer";
  }
  return "Couldn't reach the hub to settle this print — try again";
}

/**
 * The `drawer.opened` payload for a document whose print carried a drawer kick: sale -> 'sale',
 * void -> 'void', refund -> 'refund' (with the void/refund's supervisor). Other documents never kick.
 */
function drawerOpenedFor(e: JournalEvent): PayloadByType['drawer.opened'] | null {
  switch (e.type) {
    case 'drawer.opened':
      return e.payload.reason === 'no-sale' ? e.payload : null; // a pending no-sale, sealed as decided
    case 'sale.completed':
      return { reason: 'sale' };
    case 'invoice.voided':
      return { reason: 'void', supervisorId: e.payload.supervisorId };
    case 'refund.issued':
      return { reason: 'refund', supervisorId: e.payload.supervisorId };
    default:
      return null;
  }
}

export function createPrinter(deps: PrinterDeps): Printer {
  const { db, journal, helper, ui, connectivity } = deps;
  const now = deps.now ?? ((): number => Date.now());
  const sleep =
    deps.sleep ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)));
  const newJobId = deps.newJobId ?? uuidv7;
  /** No-sale opens that are printed but not journaled yet, by event id. */
  const pendingNoSale = new Set<string>();
  const isPending = (e: JournalEvent): boolean => pendingNoSale.has(e.eventId);

  const isOnline = (): boolean => connectivity.getSnapshot().state === 'online';

  async function record(
    event: JournalEvent,
    jobId: string,
    via: 'hub' | 'helper',
    status: 'printed' | 'failed' | 'uncertain',
    actorId: UserId,
    /**
     * The document was delivered AND the drawer kick went out with it: journal `drawer.opened` too.
     * 'printer' = the hub/helper proved it; 'cashier' = the cashier confirmed the print and nothing proved
     * the kick (the event is marked `evidence: 'cashier'`).
     */
    drawerKicked: false | 'printer' | 'cashier' = false,
  ): Promise<boolean> {
    try {
      const base = drawerKicked === false ? null : drawerOpenedFor(event);
      const open =
        base !== null && drawerKicked === 'cashier'
          ? { ...base, evidence: 'cashier' as const }
          : base;
      // A pending no-sale has no journaled event yet: never write a print.result for it without its open.
      if (isPending(event) && (status !== 'printed' || open === null)) return false;
      await journal.appendEvents([
        {
          type: 'print.result',
          actorId,
          payload: () => ({ sourceEventId: event.eventId, jobId, via, status }),
        },
        ...(open === null
          ? []
          : [
              {
                type: 'drawer.opened' as const,
                actorId,
                payload: () => open,
                ...(isPending(event) ? { eventId: event.eventId } : {}),
              },
            ]),
      ]);
      return true;
    } catch {
      /* a journal write failure already raised the blocking error */
      return false;
    }
  }

  async function recordReprinted(event: JournalEvent, actorId: UserId): Promise<void> {
    try {
      await journal.appendEvents([
        {
          type: 'document.reprinted',
          actorId,
          payload: () => ({ sourceEventId: event.eventId, documentNo: documentNoOf(event) }),
        },
      ]);
    } catch {
      /* see record() */
    }
  }

  async function buildDoc(
    event: JournalEvent,
    master: MasterDataSnapshot,
    reprint: boolean,
    kickDrawer: boolean,
    originalInvoice?: Invoice,
  ): Promise<PrintDoc> {
    const invoices = new Map<string, Invoice>();
    if (originalInvoice !== undefined) invoices.set(originalInvoice.id, originalInvoice);
    if (event.type === 'invoice.voided' || event.type === 'refund.issued') {
      const sales = await db.journal.where('type').equals('sale.completed').toArray();
      for (const s of sales)
        if (s.type === 'sale.completed') invoices.set(s.payload.invoice.id, s.payload.invoice);
    }
    return printDocFor(
      event,
      { master, invoiceById: (id) => invoices.get(id) },
      { reprint, kickDrawer },
    );
  }

  // ---- hub path -------------------------------------------------------------------------------

  const interpret = (s: PrintJobStatus): HubResult | null => {
    switch (s.state) {
      case 'printed':
        return { kind: 'printed', kicked: s.kicked };
      case 'failed':
        return s.fault === undefined ? { kind: 'failed' } : { kind: 'failed', fault: s.fault };
      case 'uncertain':
        return { kind: 'uncertain' };
      case 'needs_attention':
        ui.fault(faultText(s.fault));
        return null;
      default:
        return null; // queued / sending
    }
  };

  async function pollHub(
    hub: HubClient,
    jobId: string,
    first: PrintJobStatus | null,
    /** The hub certainly queued the job (its POST was answered). False: the POST may still be in flight. */
    queued = true,
    /** When the till's 30 s began: before the first POST, so it never outlasts the hub's kick cut-off. */
    start = now(),
  ): Promise<HubResult> {
    let lastFault: PrintJobStatus['fault'];
    let status = first;
    for (;;) {
      if (status !== null) {
        const r = interpret(status);
        if (r !== null) return r;
        if (status.state === 'needs_attention') lastFault = status.fault;
      }
      if (now() - start >= HUB_DEADLINE_MS) {
        return lastFault === undefined
          ? { kind: 'timeout' }
          : { kind: 'timeout', fault: lastFault };
      }
      await sleep(HUB_POLL_MS);
      try {
        status = await hub.printStatus(jobId);
      } catch (e) {
        // A 404 proves the job is gone only if the hub certainly queued it; for a POST whose reply was lost
        // it may simply not have been processed yet, so keep asking until the deadline.
        if (queued && e instanceof HubError && e.status === 404) return { kind: 'lost' };
        status = null; // transport blip: keep trying until the deadline
        if (now() - start >= HUB_DEADLINE_MS) return { kind: 'lost' };
      }
    }
  }

  async function sendViaHub(
    hub: HubClient,
    req: { jobId: string; sourceEventId: EventId; doc: PrintDoc; kickDrawer: boolean },
  ): Promise<HubResult> {
    // The deadline starts here, before the first POST (the hub measures its kick cut-off from enqueue).
    const start = now();
    let accepted: PrintJobStatus | null = null;
    // Every POST failure MAY have reached the hub (fetch rejects identically for "refused" and "reset after
    // send"), so the original is never printed another way: poll to the deadline, then report `lost`.
    for (let attempt = 0; attempt < 2 && accepted === null; attempt += 1) {
      try {
        accepted = await hub.print(req); // same jobId on the retry: the hub de-duplicates
      } catch (e) {
        if (e instanceof HubError && e.status < 500) return { kind: 'failed' };
        if (!(e instanceof HubUnreachable) && !(e instanceof HubError)) throw e;
      }
    }
    return pollHub(hub, req.jobId, accepted, accepted !== null, start);
  }

  // ---- queue ----------------------------------------------------------------------------------

  async function enqueue(
    event: JournalEvent,
    doc: PrintDoc,
    jobId: string,
    o: { reprint: boolean; kickDrawer: boolean; originalInvoice?: Invoice },
    width: 42 | 48,
  ): Promise<PrintOutcome> {
    const existing = (await db.printQueue.toArray())
      .map(asQueueRow)
      .find((r) => r !== null && r.sourceEventId === event.eventId && r.reprint === o.reprint);
    if (!existing) {
      const row: QueueRow = {
        jobId,
        sourceEventId: event.eventId,
        reprint: o.reprint,
        kickDrawer: o.kickDrawer,
        createdAt: new Date(now()).toISOString(),
        ...(o.originalInvoice === undefined ? {} : { originalInvoice: o.originalInvoice }),
      };
      await db.printQueue.put(row);
    }
    void ui.preview(doc, `${documentNoOf(event)} — not printed yet, queued`, width);
    return 'queued';
  }

  // ---- shared answers -------------------------------------------------------------------------

  /** Hub job is uncertain: a supervisor decides. Returns the final outcome. */
  async function resolveViaHub(
    hub: HubClient,
    event: JournalEvent,
    jobId: string,
    actorId: UserId,
  ): Promise<PrintOutcome> {
    const documentNo = documentNoOf(event);
    const noSale = isPending(event);
    const choice = await ui.askResolve(documentNo, { noSale });
    if (choice === null) return 'uncertain';
    if (choice === 'not_printed' && !noSale) return 'uncertain'; // only a no-sale slip is offered this
    if (noSale && choice === 'reprint') {
      ui.fault("A no-sale slip can't be reprinted — press No sale again");
      return 'uncertain';
    }
    const sup = await deps.requireSupervisorWithPin(
      `Printer may have printed part of ${documentNo}`,
    );
    if (sup === null) return 'uncertain';
    let settled: PrintJobStatus;
    try {
      settled = await hub.resolvePrint(jobId, {
        action: choice,
        supervisorId: sup.supervisorId,
        supervisorPin: sup.pin,
      });
    } catch (e) {
      ui.fault(resolveFailureText(e));
      return 'uncertain';
    }
    if (choice === 'not_printed') {
      // The hub job is now closed (failed): nothing was reprinted, the drawer did not open, nothing journaled.
      ui.fault("The no-sale slip didn't print and the drawer was not opened — press No sale again");
      return 'failed';
    }
    if (choice === 'reprint') {
      await recordReprinted(event, actorId);
      const r = await pollHub(hub, jobId, null);
      if (r.kind !== 'printed') {
        await record(event, jobId, 'hub', 'failed', actorId);
        return 'failed';
      }
    }
    ui.fault(null);
    // A hub reprint is rebuilt without the kick; only "Mark as printed" confirms the original job.
    // "Mark as printed" settles the original job: the drawer opened only if the hub says its attempt kicked.
    const proven = choice !== 'reprint' && settled.kicked;
    const done = await record(event, jobId, 'hub', 'printed', actorId, proven ? 'printer' : false);
    if (!done && isPending(event)) return noSaleNotOpened();
    return 'printed';
  }

  /** The slip may have printed, but nothing proves the drawer opened: the no-sale is not recorded. */
  function noSaleNotOpened(): PrintOutcome {
    ui.fault("The drawer didn't open — press No sale again");
    return 'failed';
  }

  /** The hub's own record of whether the job's printed attempt carried the kick; null when unreadable. */
  async function hubKicked(jobId: string): Promise<boolean | null> {
    const hub = deps.hub();
    if (hub === null) return null;
    try {
      return (await hub.printStatus(jobId)).kicked;
    } catch {
      return null;
    }
  }

  /** Bytes may have reached the printer but we cannot tell: ask the cashier. Never retries on its own. */
  async function confirmPrinted(
    event: JournalEvent,
    jobId: string,
    via: 'hub' | 'helper',
    actorId: UserId,
    /** The job carried the drawer kick: a "Yes, it printed" means the drawer opened with it. */
    drawerKicked = false,
    helperOnly = false,
  ): Promise<PrintOutcome> {
    const printed = await ui.askPrinted(documentNoOf(event));
    if (printed) {
      // The cashier's "Yes" counts as the evidence when nothing proves the kick: always on the helper (the till
      // sent the kick itself), and on the hub when its status cannot be read. A hub that says it did NOT kick
      // is proof of no open.
      let opened: false | 'printer' | 'cashier' = false;
      if (drawerKicked) {
        if (via === 'helper') opened = 'cashier';
        else {
          const k = await hubKicked(jobId);
          opened = k === true ? 'printer' : k === null ? 'cashier' : false;
        }
      }
      const done = await record(event, jobId, via, 'printed', actorId, opened);
      if (!done && isPending(event)) return noSaleNotOpened();
      return 'printed';
    }
    if (isPending(event)) {
      ui.fault("The no-sale slip didn't print and the drawer was not opened — press No sale again");
      return 'failed';
    }
    await recordReprinted(event, actorId);
    // After a hub job of unknown fate the hub is not asked again (another 30 s wait and question): the
    // REPRINT (never kicks) goes straight to the helper, else is queued. A helper question stays on the helper.
    return attempt(event, {
      reprint: true,
      kickDrawer: false,
      actorId,
      ...(via === 'hub' || helperOnly ? { via: 'helper-only' as const } : {}),
    });
  }

  // ---- main flow ------------------------------------------------------------------------------

  async function attempt(
    event: JournalEvent,
    o: {
      reprint: boolean;
      kickDrawer: boolean;
      actorId: UserId;
      originalInvoice?: Invoice;
      /** Skip the hub: the hub job's fate is unknown and was already asked about. */
      via?: 'helper-only';
    },
  ): Promise<PrintOutcome> {
    const master = deps.master();
    if (master === null) {
      ui.fault("Can't print: store settings haven't loaded yet");
      return 'failed';
    }
    let doc: PrintDoc;
    try {
      doc = await buildDoc(event, master, o.reprint, o.kickDrawer, o.originalInvoice);
    } catch (e) {
      ui.fault(
        e instanceof Error && e.message !== ''
          ? `Can't print this document: ${e.message}`
          : "Can't print this document",
      );
      return 'failed';
    }
    const jobId = newJobId();
    const hub = deps.hub();
    const width = master.receiptPrinter?.width ?? 48;

    if (o.via !== 'helper-only' && hub !== null && isOnline()) {
      const r = await sendViaHub(hub, {
        jobId,
        sourceEventId: event.eventId,
        doc,
        kickDrawer: o.kickDrawer,
      });
      switch (r.kind) {
        case 'printed': {
          ui.fault(null);
          // The hub says whether the kick went out: a late attempt prints without it.
          const done = await record(
            event,
            jobId,
            'hub',
            'printed',
            o.actorId,
            o.kickDrawer && r.kicked ? 'printer' : false,
          );
          return !done && isPending(event) ? noSaleNotOpened() : 'printed';
        }
        case 'timeout':
          // Still held at the hub after 30 s: it may print once the fault is cleared. Not `failed`
          // (that would offer an ORIGINAL again); `uncertain` makes any later "Print now" a REPRINT.
          ui.fault(
            r.fault === undefined
              ? 'The printer is not ready — the hub is still holding this document'
              : faultText(r.fault),
          );
          await record(event, jobId, 'hub', 'uncertain', o.actorId);
          return 'uncertain';
        case 'failed':
          ui.fault(
            r.fault === undefined ? "The printer didn't print this document" : faultText(r.fault),
          );
          await record(event, jobId, 'hub', 'failed', o.actorId);
          return 'failed';
        case 'uncertain':
          await record(event, jobId, 'hub', 'uncertain', o.actorId);
          return resolveViaHub(hub, event, jobId, o.actorId);
        case 'lost':
          await record(event, jobId, 'hub', 'uncertain', o.actorId);
          return confirmPrinted(event, jobId, 'hub', o.actorId, o.kickDrawer);
      }
    }

    // Hub path unavailable: the print helper, if there is one and we know the receipt printer.
    let helperState = helper.status();
    if (helperState !== 'present') helperState = await helper.probe();
    const printer = master.receiptPrinter;
    if (helperState === 'present' && printer !== null) {
      const bytes = renderBytes(doc, { width: printer.width });
      const res = await helper.print({
        jobId,
        printer: { host: printer.host, port: printer.port },
        bytesBase64: toBase64(bytes),
      });
      if (res.status === 'printed') {
        await record(
          event,
          jobId,
          'helper',
          'printed',
          o.actorId,
          o.kickDrawer ? 'printer' : false,
        );
        return 'printed';
      }
      if (res.status === 'uncertain') {
        await record(event, jobId, 'helper', 'uncertain', o.actorId);
        return confirmPrinted(
          event,
          jobId,
          'helper',
          o.actorId,
          o.kickDrawer,
          o.via === 'helper-only',
        );
      }
      // failed: not a single byte reached the printer, so queueing is safe
    }
    if (isPending(event)) {
      // Never queued: a late kick is not allowed and there is no journaled event to flush from.
      ui.fault("Can't print the no-sale slip — the drawer was not opened");
      return 'failed';
    }
    return enqueue(
      event,
      doc,
      jobId,
      {
        reprint: o.reprint,
        kickDrawer: o.kickDrawer,
        ...(o.originalInvoice === undefined ? {} : { originalInvoice: o.originalInvoice }),
      },
      width,
    );
  }

  // ---- queue flush ----------------------------------------------------------------------------

  let flushing = false;
  async function flushQueue(): Promise<void> {
    if (flushing || !isOnline()) return;
    const hub = deps.hub();
    const master = deps.master();
    if (hub === null || master === null) return;
    flushing = true;
    try {
      const rows = (await db.printQueue.toArray())
        .map(asQueueRow)
        .filter((r): r is QueueRow => r !== null)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
      for (const row of rows) {
        const event = await db.journal.where('eventId').equals(row.sourceEventId).first();
        if (event === undefined) {
          await db.printQueue.delete(row.jobId);
          continue;
        }
        let doc: PrintDoc;
        try {
          // Queued receipts go out as originals (nothing printed) and never kick the drawer late.
          doc = await buildDoc(
            event,
            master,
            row.reprint,
            false,
            row.originalInvoice as Invoice | undefined,
          );
        } catch {
          await db.printQueue.delete(row.jobId);
          continue;
        }
        const r = await sendViaHub(hub, {
          jobId: row.jobId,
          sourceEventId: event.eventId,
          doc,
          kickDrawer: false,
        });
        if (r.kind === 'printed') {
          await db.printQueue.delete(row.jobId);
          ui.fault(null);
          await record(event, row.jobId, 'hub', 'printed', event.actorId);
        } else if (r.kind === 'uncertain') {
          await db.printQueue.delete(row.jobId);
          await record(event, row.jobId, 'hub', 'uncertain', event.actorId);
          await resolveViaHub(hub, event, row.jobId, event.actorId);
        } else {
          if (r.kind === 'failed' || r.kind === 'timeout') {
            ui.fault(r.fault === undefined ? null : faultText(r.fault));
          }
          break; // keep the row (same jobId, so a re-POST never double-prints) and stop
        }
      }
    } finally {
      flushing = false;
    }
  }

  // ---- print path (status bar) ----------------------------------------------------------------

  const printPath = (): PrintPath => {
    if (isOnline()) return 'hub';
    return helper.status() === 'present' && deps.master()?.receiptPrinter != null
      ? 'helper'
      : 'none';
  };

  return {
    async printEvent(event, opts = {}) {
      return attempt(event, {
        reprint: opts.reprint === true,
        kickDrawer: opts.kickDrawer === true,
        actorId: opts.actorId ?? event.actorId,
        ...(opts.originalInvoice === undefined ? {} : { originalInvoice: opts.originalInvoice }),
      });
    },
    async printNoSale(pending) {
      const event = {
        eventId: pending.eventId,
        businessId: '',
        storeId: '',
        tillId: '',
        seq: 0,
        type: 'drawer.opened',
        schemaVersion: 1,
        occurredAt: pending.payload.slipAt ?? new Date(now()).toISOString(),
        businessDate: '',
        actorId: pending.actorId,
        training: false,
        payload: pending.payload,
        prevHash: '',
        hash: '',
      } as unknown as JournalEvent;
      pendingNoSale.add(pending.eventId);
      try {
        return await attempt(event, {
          reprint: false,
          kickDrawer: true,
          actorId: pending.actorId,
        });
      } finally {
        pendingNoSale.delete(pending.eventId);
      }
    },
    flushQueue,
    queuedCount: () => db.printQueue.count(),
    printPath,
    subscribePath(fn) {
      const a = connectivity.subscribe(fn);
      const b = helper.subscribe(fn);
      return () => {
        a();
        b();
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// App-wide instance
// ---------------------------------------------------------------------------------------------

let instance: Printer | null = null;
const activeHub = (): HubClient | null => {
  try {
    return hubClient();
  } catch {
    return null; // not configured yet (unpaired)
  }
};

const printer = (): Printer => {
  instance ??= createPrinter({
    db: tillDb(),
    // Resolved per call: the status bar reads the print path before the till is paired / the journal exists.
    journal: { appendEvents: (drafts) => defaultJournal().appendEvents(drafts) },
    master: getMasterData,
    hub: activeHub,
    connectivity: defaultConnectivity,
    helper: defaultHelper,
    ui: printPrompts.ui,
    requireSupervisorWithPin: defaultRequireSupervisorWithPin,
  });
  return instance;
};

/** Tests: replace (or clear) the app-wide printer. */
export const setPrinter = (p: Printer | null): void => {
  instance = p;
};

export const printEvent = (event: JournalEvent, opts?: PrintOptions): Promise<PrintOutcome> =>
  printer().printEvent(event, opts);

export const printNoSale = (pending: PendingNoSale): Promise<PrintOutcome> =>
  printer().printNoSale(pending);

export const flushPrintQueue = (): Promise<void> => printer().flushQueue();

/**
 * Boot hook: probe the helper (now, on entering standalone, every 60 s), flush the print queue now and
 * whenever the hub comes back. Returns a stop function.
 */
export function startPrinting(): () => void {
  const stopProbe = startHelperProbe({
    onChange: (fn) => defaultConnectivity.onChange(fn),
    refreshMinVersion: async () => {
      if (defaultConnectivity.getSnapshot().state !== 'online') return;
      const t = await hubClient().time();
      setMinHelperVersion(t.minHelperVersion);
    },
  });
  const off = defaultConnectivity.onChange((s) => {
    if (s === 'online') void flushPrintQueue();
  });
  void flushPrintQueue();
  return () => {
    stopProbe();
    off();
  };
}

/** Status bar: which path a receipt would take right now. */
const subscribePath = (fn: () => void): (() => void) => printer().subscribePath(fn);
const currentPath = (): PrintPath => printer().printPath();
const serverPath = (): PrintPath => 'none';

export function usePrintPath(): PrintPath {
  return useSyncExternalStore(subscribePath, currentPath, serverPath);
}
