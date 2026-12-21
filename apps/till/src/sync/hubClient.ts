/**
 * Typed hub client: one method per hub endpoint, every response parsed with the contract's zod schemas.
 *
 * Errors:
 *  - HubUnreachable: network failure or 5 s timeout (no HTTP response). `requestNotSent` is true only for a
 *    connection failure (TypeError); a timeout/abort may have come after the request reached the hub.
 *  - HubError { status, body }: any non-2xx response (body = parsed JSON, or text if not JSON), and also
 *    a 2xx response whose body fails the contract schema (status is the HTTP status, body is the raw
 *    parsed JSON, `issues` lists the zod problems).
 *
 * Connectivity: any HTTP response below 500 reports "seen" (the hub is reachable); a time response
 * also carries the hub clock; network failures and 5xx report a failure.
 */
import { z } from 'zod';
import {
  TimeResponseSchema,
  PairResponseSchema,
  EventsResponseSchema,
  TillCursorSchema,
  TillEventsPageSchema,
  MasterResponseSchema,
  InvoiceLookupResponseSchema,
  PrintJobStatusSchema,
  EventsErrorSchema,
  PairErrorSchema,
  ApiErrorSchema,
  type TimeResponse,
  type PairRequest,
  type PairResponse,
  type EventsResponse,
  type TillHead,
  type TillCursor,
  type TillEventsPage,
  type MasterResponse,
  type InvoiceLookupResponse,
  type PrintRequest,
  type PrintJobStatus,
  type PrintResolveRequest,
  type EventsError,
  type PairError,
} from '../contracts';
import type { JournalEvent, TillId } from '../core';
import { connectivity, type Connectivity } from './connectivity';
import { flagNeedsRepair } from '../device/repair';

export const HUB_TIMEOUT_MS = 5_000;

export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly issues?: string[],
  ) {
    super(`Hub error ${status}`);
    this.name = 'HubError';
  }
}

/**
 * The hub could not be reached (or did not answer in time). In a browser fetch rejects with the same
 * TypeError for "connection refused" and "connection reset after the request was sent", so NO caller may
 * treat this as "the request was not sent": a side-effecting action (a print) must never be redone another
 * way because of it. The print helper is used only when connectivity said standalone before the first attempt.
 */
export class HubUnreachable extends Error {
  constructor(override readonly cause?: unknown) {
    super('Hub unreachable');
    this.name = 'HubUnreachable';
  }
}

type EventsConflict = Extract<EventsError, { error: 'event_conflict' | 'seq_conflict' }>;
type EventsRetired = Extract<EventsError, { error: 'till_retired' }>;
type EventsInvalid = Extract<EventsError, { error: 'invalid_event' }>;

export type HubErrorBody =
  | { kind: 'conflict'; value: EventsConflict }
  | { kind: 'invalid'; value: EventsInvalid }
  /** 409 `till_retired`: the hub holds this till's `till.retired` event and takes nothing after it. */
  | { kind: 'retired'; value: EventsRetired }
  | { kind: 'pair'; value: PairError }
  /** 403 `wrong_till`: the token belongs to another till than the request names. */
  | { kind: 'wrong_till' }
  /** 401 `till_revoked`: the hub no longer accepts this till's token. */
  | { kind: 'revoked' }
  /** 401 `unauthorized`: missing or unknown token. */
  | { kind: 'unauthorized' }
  | { kind: 'unknown' };

/** Classify a HubError body against the contract's typed error shapes. */
export function classifyHubError(err: HubError): HubErrorBody {
  const e = EventsErrorSchema.safeParse(err.body);
  if (e.success) {
    const v = e.data;
    switch (v.error) {
      case 'event_conflict':
      case 'seq_conflict':
        return { kind: 'conflict', value: v };
      case 'invalid_event':
        return { kind: 'invalid', value: v };
      case 'wrong_till':
        return { kind: 'wrong_till' };
      case 'till_revoked':
        return { kind: 'revoked' };
      case 'till_retired':
        return { kind: 'retired', value: v };
    }
  }
  const p = PairErrorSchema.safeParse(err.body);
  if (p.success) return { kind: 'pair', value: p.data };
  if (err.status === 401 && ApiErrorSchema.safeParse(err.body).data?.error === 'unauthorized')
    return { kind: 'unauthorized' };
  return { kind: 'unknown' };
}

export interface HubHooks {
  onSeen(hubNowIso?: string): void;
  onFailure(): void;
  /**
   * An authenticated call was refused because the hub no longer recognises this till: 401 till_revoked /
   * unauthorized or 403 wrong_till. One hook covers every call path (outbox, master data, print, cursor).
   */
  onAuthRejected?(kind: 'revoked' | 'wrong_till' | 'unauthorized'): void;
}

export interface HubClientOptions {
  fetch?: typeof fetch;
  hooks?: HubHooks | null;
}

export interface HubClient {
  readonly origin: string;
  time(): Promise<TimeResponse>;
  pair(req: PairRequest): Promise<PairResponse>;
  /** `head` = the till's journal head at send time (retiring a till: how many sales are still unsent). */
  postEvents(events: JournalEvent[], head?: TillHead): Promise<EventsResponse>;
  cursor(): Promise<TillCursor>;
  eventsPage(afterSeq: number, limit: number): Promise<TillEventsPage>;
  master(sinceVersion?: number): Promise<MasterResponse | 'not-modified'>;
  lookupInvoice(tillId: TillId, documentNo: string): Promise<InvoiceLookupResponse | null>;
  print(req: PrintRequest): Promise<PrintJobStatus>;
  printStatus(jobId: string): Promise<PrintJobStatus>;
  resolvePrint(jobId: string, body: PrintResolveRequest): Promise<PrintJobStatus>;
}

/**
 * What the till accepts from the hub: the hub always sends `kicked`, but an older hub does not. A missing
 * `kicked` is read as NOT kicked, so the till never journals a drawer open it cannot prove.
 */
const LenientJobStatusSchema = PrintJobStatusSchema.extend({ kicked: z.boolean().optional() });

/** The schema's optional `fault` carries `undefined`; the contract's PrintJobStatus type does not. */
const toJobStatus = (s: z.infer<typeof LenientJobStatusSchema>): PrintJobStatus => ({
  jobId: s.jobId,
  state: s.state,
  ...(s.fault === undefined ? {} : { fault: s.fault }),
  kicked: s.kicked === true,
});

const defaultHooks = (c: Connectivity): HubHooks => ({
  onSeen: (t) => c.reportSeen(t),
  onFailure: () => c.reportFailure(),
});

export function createHubClient(
  origin: string,
  token: string | null,
  opts: HubClientOptions = {},
): HubClient {
  const base = origin.replace(/\/+$/, '');
  const doFetch =
    opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const hooks = opts.hooks === undefined ? defaultHooks(connectivity) : opts.hooks;

  async function request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    auth = true,
  ): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = {};
    if (auth && token !== null) headers['authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
      });
    } catch (e) {
      hooks?.onFailure();
      throw new HubUnreachable(e);
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
    }
    if (res.status >= 500) hooks?.onFailure();
    if (auth && token !== null && (res.status === 401 || res.status === 403)) {
      const c = classifyHubError(new HubError(res.status, json));
      if (c.kind === 'revoked' || c.kind === 'wrong_till' || c.kind === 'unauthorized')
        hooks?.onAuthRejected?.(c.kind);
    }
    return { status: res.status, json };
  }

  function seen(hubNowIso?: string): void {
    hooks?.onSeen(hubNowIso);
  }

  function parse<S extends z.ZodTypeAny>(schema: S, status: number, json: unknown): z.infer<S> {
    const r = schema.safeParse(json);
    if (!r.success) {
      throw new HubError(
        status,
        json,
        r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      );
    }
    return r.data;
  }

  async function call<S extends z.ZodTypeAny>(
    schema: S,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    auth = true,
  ): Promise<z.infer<S>> {
    const { status, json } = await request(method, path, body, auth);
    if (status < 200 || status >= 300) {
      if (status < 500) seen();
      throw new HubError(status, json);
    }
    const data = parse(schema, status, json);
    seen();
    return data;
  }

  return {
    origin: base,
    async time() {
      const { status, json } = await request('GET', '/v1/time', undefined, false);
      if (status < 200 || status >= 300) throw new HubError(status, json);
      const t = parse(TimeResponseSchema, status, json);
      seen(t.now);
      return t;
    },
    pair: (req) => call(PairResponseSchema, 'POST', '/v1/pair', req, false),
    postEvents: (events, head) =>
      call(
        EventsResponseSchema,
        'POST',
        '/v1/events',
        head === undefined ? { events } : { events, head },
      ),
    cursor: () => call(TillCursorSchema, 'GET', '/v1/tills/me/cursor'),
    eventsPage: (afterSeq, limit) =>
      call(TillEventsPageSchema, 'GET', `/v1/tills/me/events?afterSeq=${afterSeq}&limit=${limit}`),
    async master(sinceVersion) {
      const q = sinceVersion === undefined ? '' : `?since=${sinceVersion}`;
      const { status, json } = await request('GET', `/v1/master${q}`);
      if (status === 304) {
        seen();
        return 'not-modified';
      }
      if (status < 200 || status >= 300) {
        if (status < 500) seen();
        throw new HubError(status, json);
      }
      const m = parse(MasterResponseSchema, status, json);
      seen();
      return m;
    },
    async lookupInvoice(tillId, documentNo) {
      const q = `?tillId=${encodeURIComponent(tillId)}&documentNo=${encodeURIComponent(documentNo)}`;
      const { status, json } = await request('GET', `/v1/invoices${q}`);
      if (status === 404) {
        seen();
        return null;
      }
      if (status < 200 || status >= 300) {
        if (status < 500) seen();
        throw new HubError(status, json);
      }
      const r = parse(InvoiceLookupResponseSchema, status, json);
      seen();
      return r;
    },
    print: async (req) => toJobStatus(await call(LenientJobStatusSchema, 'POST', '/v1/print', req)),
    printStatus: async (jobId) =>
      toJobStatus(
        await call(LenientJobStatusSchema, 'GET', `/v1/print/${encodeURIComponent(jobId)}`),
      ),
    resolvePrint: async (jobId, body) =>
      toJobStatus(
        await call(
          LenientJobStatusSchema,
          'POST',
          `/v1/print/${encodeURIComponent(jobId)}/resolve`,
          body,
        ),
      ),
  };
}

// ---------------------------------------------------------------------------------------------
// App-wide wiring: the active client + the connectivity probe.
// ---------------------------------------------------------------------------------------------

let active: HubClient | null = null;
let activeToken: string | null = null;

/** Set (or replace) the app's hub origin/token; points the connectivity probe at it. */
export function configureHub(
  origin: string,
  token: string | null,
  c: Connectivity = connectivity,
): HubClient {
  activeToken = token;
  active = createHubClient(origin, token, {
    hooks: {
      ...defaultHooks(c),
      // A slow call made with a token that has since been replaced (re-pair) must not re-block the till.
      onAuthRejected: () => {
        if (activeToken === token) void flagNeedsRepair();
      },
    },
  });
  // The probe uses a hook-free client: the polling loop does its own accounting.
  const probeClient = createHubClient(origin, token, { hooks: null });
  c.setProbe(() => probeClient.time());
  return active;
}

export function hubClient(): HubClient {
  if (active === null) throw new Error('Hub not configured: call configureHub() first');
  return active;
}
