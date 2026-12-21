import * as fs from 'node:fs';
import { Agent, request } from 'undici';
import {
  buildInvoice,
  computeZReading,
  foldTillState,
  formatDocumentNo,
  makeEvent,
  nextSerial,
  printDocFor,
  quoteCart,
  renderBytes,
  sealEvent,
} from '@pos-base/core';
import type {
  BusinessDate,
  Cart,
  Invoice,
  IsoTimestamp,
  JournalEvent,
  MasterDataSnapshot,
  PrintDoc,
  UnsealedEvent,
  UserId,
  ZReading,
} from '@pos-base/core';
import { request as httpRequest } from 'node:http';
import type { PrinterFault } from '@pos-base/escpos-transport';
import type { PairResponse, PrintJobStatus, TillCursor } from '../contract/index.js';

/** HTTPS client for the hub: trusts only the test certificate, validates it against `hostname`. */
export class HubHttp {
  private readonly agent: Agent;
  constructor(
    readonly port: number,
    certFile: string,
    hostname: string,
  ) {
    // The cert is self-signed, so it is its own CA: we trust exactly that cert and still verify
    // the server name (SNI + hostname check) instead of using rejectUnauthorized:false.
    this.agent = new Agent({
      connect: { ca: fs.readFileSync(certFile, 'utf8'), servername: hostname },
    });
  }
  async call<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; json: T }> {
    const res = await request(`https://127.0.0.1:${this.port}${path}`, {
      dispatcher: this.agent,
      method,
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.token !== undefined ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      headersTimeout: 5000,
      bodyTimeout: 5000,
    });
    const text = await res.body.text();
    return { status: res.statusCode, json: (text === '' ? null : JSON.parse(text)) as T };
  }
  async close(): Promise<void> {
    await this.agent.close();
  }
}

export interface HelperResult {
  jobId: string;
  status: 'printed' | 'failed' | 'uncertain';
  fault?: PrinterFault;
  duplicate: boolean;
}

/**
 * HTTP client for the real `apps/print-helper` running on the till device (docs/plans/
 * 2026-12-05-r1-print-helper.md): posts the bytes the till rendered, base64, with the hub's
 * `Origin` (the helper rejects any other). Uses `node:http` because fetch owns the Origin header.
 */
export class HelperClient {
  constructor(
    private readonly helperUrl: string,
    private readonly origin: string,
  ) {}

  async print(req: {
    jobId: string;
    printer: { host: string; port: number };
    bytes: Uint8Array;
  }): Promise<HelperResult> {
    const body = JSON.stringify({
      jobId: req.jobId,
      printer: req.printer,
      bytesBase64: Buffer.from(req.bytes).toString('base64'),
    });
    const { status, text } = await new Promise<{ status: number; text: string }>(
      (resolve, reject) => {
        const r = httpRequest(
          `${this.helperUrl}/v1/print`,
          {
            method: 'POST',
            headers: {
              origin: this.origin,
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }),
            );
          },
        );
        r.once('error', reject);
        r.end(body);
      },
    );
    if (status !== 200) throw new Error(`helper print rejected: ${status} ${text}`);
    return JSON.parse(text) as HelperResult;
  }
}

const CASHIER = 'user-1001' as UserId;
const MINUTE = 60_000;

/**
 * A scripted till: keeps its own sealed journal, mints events with core, and talks to the hub over
 * HTTPS. It never computes tax, serials, hashes or readings itself: that is all core.
 */
export class TillClient {
  readonly journal: JournalEvent[] = [];
  readonly helperPrints: Array<{ jobId: string; eventId: string; bytes: Uint8Array }> = [];
  readonly hubPrints: Array<{ jobId: string; eventId: string; doc: PrintDoc }> = [];
  token = '';
  tillId = '';
  master!: MasterDataSnapshot;
  private clockMs: number;
  private sold = 0;

  constructor(
    private readonly http: HubHttp,
    startAt: string,
    private readonly helper: HelperClient,
  ) {
    this.clockMs = Date.parse(startAt);
  }

  private now(): IsoTimestamp {
    this.clockMs += MINUTE;
    return (new Date(this.clockMs + 8 * 3_600_000).toISOString().replace('Z', '') +
      '+08:00') as IsoTimestamp;
  }

  private append(unsealed: UnsealedEvent): JournalEvent {
    const e = sealEvent(this.journal[this.journal.length - 1] ?? null, unsealed);
    this.journal.push(e);
    return e;
  }

  private env(training = false): Parameters<typeof makeEvent>[2] {
    const at = this.now();
    return {
      eventId: crypto.randomUUID() as JournalEvent['eventId'],
      businessId: this.master.business.id,
      storeId: this.master.store.id,
      tillId: this.master.till.id,
      occurredAt: at,
      businessDate: at.slice(0, 10) as BusinessDate,
      actorId: CASHIER,
      training,
    };
  }

  async pair(code: string): Promise<PairResponse> {
    const res = await this.http.call<PairResponse>('POST', '/v1/pair', {
      body: { pairingCode: code, deviceLabel: 'scripted-till' },
    });
    if (res.status !== 200) throw new Error(`pair failed: ${res.status}`);
    this.token = res.json.tillToken;
    this.tillId = res.json.identity.tillId;
    return res.json;
  }

  async fetchMaster(): Promise<MasterDataSnapshot> {
    const res = await this.http.call<{ version: number; snapshot: MasterDataSnapshot }>(
      'GET',
      '/v1/master',
      { token: this.token },
    );
    if (res.status !== 200) throw new Error(`master failed: ${res.status}`);
    this.master = res.json.snapshot;
    return this.master;
  }

  /** till.initialized + shift.opened. */
  openDay(): void {
    this.append(
      makeEvent(
        'till.initialized',
        {
          gtCarriedForward: 0 as never,
          zCounterCarriedForward: 0,
          gtResetCounter: 0,
          nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
        },
        this.env(),
      ),
    );
    this.append(
      makeEvent(
        'shift.opened',
        { shiftId: `${this.tillId}-shift-1`, openingFloat: 0 as never },
        this.env(),
      ),
    );
  }

  /** One sale from a sample cart, with the serial and document number from core's till state. */
  sell(cart: Cart): JournalEvent {
    const serialNo = nextSerial(foldTillState(this.journal), 'invoice');
    const env = this.env();
    const { totals } = quoteCart(cart, this.master);
    const invoice: Invoice = buildInvoice({
      cart,
      master: this.master,
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: totals.totalDue }],
      id: `${this.tillId}-inv-${++this.sold}`,
      serialNo,
      businessDate: env.businessDate,
      issuedAt: env.occurredAt,
      cashierId: CASHIER,
      training: false,
    });
    invoice.documentNo = formatDocumentNo('invoice', serialNo, this.master.till.invoiceSerialWidth);
    return this.append(makeEvent('sale.completed', { invoice }, env));
  }

  private ctx(): { master: MasterDataSnapshot; invoiceById: (id: string) => Invoice | undefined } {
    return {
      master: this.master,
      invoiceById: (id) => {
        for (const e of this.journal) {
          if (e.type === 'sale.completed' && e.payload.invoice.id === id) return e.payload.invoice;
        }
        return undefined;
      },
    };
  }

  private recordPrint(
    event: JournalEvent,
    jobId: string,
    via: 'hub' | 'helper',
    status: 'printed' | 'failed' | 'uncertain',
  ): void {
    this.append(
      makeEvent('print.result', { sourceEventId: event.eventId, jobId, via, status }, this.env()),
    );
  }

  /** Prints through the hub queue (receipt + drawer kick), polls until printed, records the result. */
  async printViaHub(event: JournalEvent): Promise<PrintJobStatus> {
    const jobId = crypto.randomUUID();
    const doc = printDocFor(event, this.ctx(), { reprint: false });
    const post = await this.http.call('POST', '/v1/print', {
      token: this.token,
      body: { jobId, sourceEventId: event.eventId, doc, kickDrawer: true },
    });
    if (post.status !== 202) throw new Error(`print rejected: ${post.status}`);
    const deadline = Date.now() + 5000;
    for (;;) {
      const s = await this.http.call<PrintJobStatus>('GET', `/v1/print/${jobId}`, {
        token: this.token,
      });
      if (s.json.state === 'printed') {
        this.hubPrints.push({ jobId, eventId: event.eventId, doc });
        this.recordPrint(event, jobId, 'hub', 'printed');
        return s.json;
      }
      if (Date.now() > deadline) throw new Error(`print job stuck in ${s.json.state}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /** Hub is down: render with core, hand the bytes to the helper, record `print.result via helper`. */
  async printViaHelper(event: JournalEvent): Promise<HelperResult & { bytes: Uint8Array }> {
    const jobId = crypto.randomUUID();
    const printer = this.master.receiptPrinter;
    if (!printer) throw new Error('till has no receipt printer');
    const doc = printDocFor(event, this.ctx(), { reprint: false, kickDrawer: true });
    const bytes = renderBytes(doc, { width: printer.width });
    const res = await this.helper.print({
      jobId,
      printer: { host: printer.host, port: printer.port },
      bytes,
    });
    this.helperPrints.push({ jobId, eventId: event.eventId, bytes });
    this.recordPrint(event, jobId, 'helper', res.status);
    return { ...res, bytes };
  }

  /** Appends a reading.z over this till's own journal and returns the reading. */
  closeDay(businessDate: string): ZReading {
    const env = this.env();
    const reading = computeZReading(this.journal, {
      businessDate: businessDate as BusinessDate,
      to: env.occurredAt,
    });
    this.append(makeEvent('reading.z', { reading }, env));
    return reading;
  }

  /** The hub's view of this till (throws when the hub is unreachable). */
  async cursor(): Promise<TillCursor> {
    const res = await this.http.call<TillCursor>('GET', '/v1/tills/me/cursor', {
      token: this.token,
    });
    if (res.status !== 200) throw new Error(`cursor failed: ${res.status}`);
    return res.json;
  }

  /** Reconnect: resend everything above the hub's contiguous seq, in chunks. */
  async sync(chunk = 50): Promise<TillCursor> {
    const cur = await this.cursor();
    const pending = this.journal.filter((e) => e.seq > cur.hubContiguousSeq);
    for (let i = 0; i < pending.length; i += chunk) {
      const res = await this.http.call('POST', '/v1/events', {
        token: this.token,
        body: { events: pending.slice(i, i + chunk) },
      });
      if (res.status !== 200) {
        throw new Error(`push failed: ${res.status} ${JSON.stringify(res.json)}`);
      }
    }
    return this.cursor();
  }
}
