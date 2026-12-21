/**
 * Fake hub for e2e: serves the built till (apps/till/dist, SPA fallback) AND the /v1/* API on ONE origin,
 * like the real hub does in production. Plain HTTP on 127.0.0.1 (localhost is a secure context in Chromium,
 * so service workers / Web Locks / IndexedDB behave as on HTTPS) instead of a self-signed cert.
 *
 * Behaves like apps/hub/src/api (status codes, error bodies, auth) and validates every request body and
 * response body with the REAL hub contract (`@pos-base/hub/contract`, via src/contracts.ts); a response that
 * violates the contract is recorded in contractErrors() and answered with 500 so the test fails loudly.
 *
 *  - /v1/pair: bad body 400 invalid_request; fresh pair of a till with a live token and no/ahead head 409
 *    till_in_use; bad/expired code 403; `limited` code 429 too_many_attempts.
 *  - bearer auth: header must match /^Bearer [A-Za-z0-9_-]{20,128}$/; unknown token 401 unauthorized.
 *  - /v1/events: batch of 0 or >500 -> 400 invalid_request; invalid event 422; conflicts 409; other till 403.
 *  - /v1/tills/me/events: afterSeq/limit non-integer or limit outside 1..1000 -> 400 invalid_request.
 *  - /v1/print: jobId must be a UUID (400 invalid_request + message); a jobId owned by another till 409
 *    job_id_conflict; a job of another till is 404 on GET/resolve; resolve checks the supervisor PIN against
 *    the master users (403 supervisor_pin_invalid) and only 'uncertain'/'failed' jobs (409 not_resolvable).
 * Not modelled: the real hub's 503 hub_not_ready / master_not_ready, event-skew bookkeeping, print retries.
 */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { z } from 'zod';
import { tillSnapshot, validateEvent } from '@pos-base/core';
import { verifyPin } from '@pos-base/core';
import type { JournalEvent, StoreMasterData, TillId } from '@pos-base/core';
import {
  TimeResponseSchema,
  PairRequestSchema,
  PairResponseSchema,
  EventsRequestSchema,
  EventsResponseSchema,
  TillCursorSchema,
  TillEventsPageSchema,
  MasterResponseSchema,
  InvoiceLookupResponseSchema,
  PrintRequestSchema,
  PrintJobStatusSchema,
  PrintResolveRequestSchema,
  PairErrorSchema,
  EventsErrorSchema,
  ApiErrorSchema,
  HUB_API_VERSION,
  MAX_EVENTS_PER_BATCH,
  MAX_EVENTS_PAGE,
  type PrintRequest,
  type PrintJobStatus,
  type TillCursor,
} from '../../src/contracts';

export type PrintMode = 'printed' | 'needs_attention' | 'uncertain';

export interface PairingCodeEntry {
  tillId: string;
  expired?: boolean;
  /** Answer 429 too_many_attempts, as the real hub does after repeated wrong codes. */
  limited?: boolean;
}

export interface FakeHubOptions {
  seed: StoreMasterData;
  offline?: boolean;
  pairingCodes?: Record<string, PairingCodeEntry>;
  printMode?: PrintMode;
  minHelperVersion?: string;
  hubId?: string;
  /** Override the clock the hub reports (ms epoch); default real time. */
  nowMs?: () => number;
}

export interface FakeHub {
  origin: string;
  setOffline(b: boolean): void;
  /** Revoke every token of a till: its calls then get 401 till_revoked (like the real hub after a removal). */
  revokeTill(tillId: string): void;
  /** Set a till's lifecycle status in master data (bumps the version so the till picks it up). */
  setTillStatus(tillId: string, status: 'active' | 'retiring' | 'retired'): void;
  /** The last `head` each till reported on POST /v1/events. */
  heads(): Record<string, { seq: number; unsentSales: number }>;
  /** Bodies of every POST /v1/pair seen (to check `resume`). */
  pairRequests(): unknown[];
  /** Stop serving the till's own files (the page must then come from the service-worker cache). */
  setStaticOffline(b: boolean): void;
  events(): JournalEvent[];
  prints(): PrintRequest[];
  seedEvents(tillId: string, events: JournalEvent[]): void;
  setMaster(store: StoreMasterData): void;
  setPrintMode(mode: PrintMode): void;
  contractErrors(): string[];
  close(): Promise<void>;
}

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(pathname: string, res: ServerResponse): void {
  let rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  if (rel.startsWith('..')) rel = '';
  let file = join(DIST, rel);
  if (!existsSync(file) || !statSync(file).isFile()) {
    // SPA fallback (but not for things that look like assets)
    if (extname(rel) !== '' && rel !== '') {
      res.writeHead(404).end('not found');
      return;
    }
    file = join(DIST, 'index.html');
  }
  const body = readFileSync(file);
  const noCache = file.endsWith('sw.js') || file.endsWith('index.html');
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': noCache ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

interface TillStore {
  bySeq: Map<number, JournalEvent>;
  byId: Map<string, JournalEvent>;
}

export async function startFakeHub(opts: FakeHubOptions): Promise<FakeHub> {
  let master = structuredClone(opts.seed);
  let offline = opts.offline === true;
  let staticOffline = false;
  let printMode: PrintMode = opts.printMode ?? 'printed';
  const hubId = opts.hubId ?? 'hub-fake';
  const minHelperVersion = opts.minHelperVersion ?? '1.0.0';
  const nowMs = opts.nowMs ?? ((): number => Date.now());
  const pairingCodes: Record<string, PairingCodeEntry> = opts.pairingCodes ?? {
    'ABCDE-12345': { tillId: 'till-1' },
  };
  const tokens = new Map<string, string>(); // token -> tillId
  const revokedTokens = new Set<string>();
  const retiredTills = new Set<string>();
  const headsByTill = new Map<string, { seq: number; unsentSales: number }>();
  const pairBodies: unknown[] = [];
  const tills = new Map<string, TillStore>();
  const printJobs = new Map<string, PrintJobStatus>();
  const printRequests: PrintRequest[] = [];
  const errors: string[] = [];
  let origin = '';
  let tokenCounter = 0;

  const store = (tillId: string): TillStore => {
    let s = tills.get(tillId);
    if (!s) {
      s = { bySeq: new Map(), byId: new Map() };
      tills.set(tillId, s);
    }
    return s;
  };

  const send = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  /** An error body, checked against the real contract's error shapes where it has one. */
  const sendError = (
    res: ServerResponse,
    status: number,
    body: { error: string } & Record<string, unknown>,
  ): void => {
    const known =
      PairErrorSchema.safeParse(body).success ||
      EventsErrorSchema.safeParse(body).success ||
      ApiErrorSchema.safeParse(body).success;
    if (!known) errors.push(`error body violates contract: ${JSON.stringify(body)}`);
    send(res, status, body);
  };

  /** Validate a response body against its contract schema before sending. */
  const sendValid = <S extends z.ZodTypeAny>(
    res: ServerResponse,
    status: number,
    schema: S,
    body: unknown,
    label: string,
  ): void => {
    const r = schema.safeParse(body);
    if (!r.success) {
      errors.push(`${label}: response violates contract: ${r.error.message}`);
      send(res, 500, { error: 'fake_hub_contract_violation', label });
      return;
    }
    send(res, status, body);
  };

  const cursorFor = (tillId: string): TillCursor => {
    const s = store(tillId);
    let contiguous = 0;
    while (s.bySeq.has(contiguous + 1)) contiguous += 1;
    const max = Math.max(0, ...s.bySeq.keys());
    const missing: number[] = [];
    for (let n = contiguous + 1; n < max && missing.length < 100; n += 1) {
      if (!s.bySeq.has(n)) missing.push(n);
    }
    return { hubContiguousSeq: contiguous, cloudAckedSeq: 0, missing };
  };

  const bearer = (req: IncomingMessage): string | null => {
    const m = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(
      typeof req.headers['authorization'] === 'string' ? req.headers['authorization'] : '',
    );
    return m?.[1] ?? null;
  };
  const authTill = (req: IncomingMessage): string | null => {
    const t = bearer(req);
    return t === null ? null : (tokens.get(t) ?? null);
  };

  /** Parsed JSON body, or undefined when it is not JSON (the schemas then reject it). */
  const readJson = async (req: IncomingMessage): Promise<unknown> => {
    try {
      return JSON.parse((await readBody(req)) || 'null');
    } catch {
      return undefined;
    }
  };

  const jobTill = new Map<string, string>(); // jobId -> owning till
  const settleOnGet = new Set<string>(); // reprinted jobs: queued now, printed on the next GET

  const allEvents = (): JournalEvent[] =>
    [...tills.values()]
      .flatMap((s) => [...s.bySeq.values()])
      .sort((a, b) => (a.tillId === b.tillId ? a.seq - b.seq : a.tillId < b.tillId ? -1 : 1));

  const printOutcome = (): PrintJobStatus['state'] => printMode;

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;

    if (method === 'GET' && path === '/v1/time') {
      sendValid(
        res,
        200,
        TimeResponseSchema,
        {
          now: new Date(nowMs()).toISOString(),
          clockSynced: true,
          hubId,
          apiVersion: HUB_API_VERSION,
          minHelperVersion,
        },
        'GET /v1/time',
      );
      return;
    }

    if (method === 'POST' && path === '/v1/pair') {
      const raw = await readJson(req);
      pairBodies.push(raw);
      const parsed = PairRequestSchema.safeParse(raw);
      if (!parsed.success) return sendError(res, 400, { error: 'invalid_request' });
      const entry = pairingCodes[parsed.data.pairingCode];
      if (!entry) return sendError(res, 403, { error: 'pairing_code_invalid' });
      if (entry.limited === true) return sendError(res, 429, { error: 'too_many_attempts' });
      if (entry.expired === true) return sendError(res, 403, { error: 'pairing_code_expired' });
      const till = master.tills.find((t) => t.id === entry.tillId);
      if (!till || retiredTills.has(till.id))
        return sendError(res, 403, { error: 'pairing_code_invalid' });
      const resume = parsed.data.resume;
      if (resume !== undefined) {
        // Like the real hub: checked before the code is used or any token revoked.
        if (resume.tillId !== till.id)
          return sendError(res, 403, { error: 'pairing_code_wrong_till' });
        const s = store(till.id).bySeq;
        let h = 0;
        while (s.has(h + 1)) h += 1;
        const first = resume.chain[0];
        const last = resume.chain[resume.chain.length - 1];
        if (first !== undefined && last !== undefined) {
          const mine = resume.chain.find((c) => c.seq === h);
          const ok =
            h <= last.seq &&
            (h === 0 ? first.seq === 1 : first.seq <= h && mine?.hash === s.get(h)?.hash);
          if (!ok) return sendError(res, 409, { error: 'journal_mismatch' });
        }
      }
      if (resume === undefined) {
        // Like the real hub: a fresh pair of a till with a live token is refused (before anything is used
        // up) unless the hub knows its head and holds all of it.
        const live = [...tokens].some(([t, id]) => id === till.id && !revokedTokens.has(t));
        if (live) {
          const head = headsByTill.get(till.id);
          let h = 0;
          const s = store(till.id).bySeq;
          while (s.has(h + 1)) h += 1;
          if (head === undefined || head.seq > h)
            return sendError(res, 409, { error: 'till_in_use' });
        }
      }
      for (const [t, id] of tokens) if (id === till.id) revokedTokens.add(t);
      tokenCounter += 1;
      // The real hub's tokens are 20-128 chars of [A-Za-z0-9_-]; its auth rejects anything else.
      const tillToken = `tok_${till.id}_${tokenCounter}_`
        .replace(/[^A-Za-z0-9_-]/g, '_')
        .padEnd(32, 'x');
      tokens.set(tillToken, till.id);
      sendValid(
        res,
        200,
        PairResponseSchema,
        {
          tillToken,
          identity: {
            tillId: till.id,
            storeId: till.storeId,
            businessId: master.business.id,
            min: till.min,
            hubId,
            hubOrigin: origin,
          },
        },
        'POST /v1/pair',
      );
      return;
    }

    // ---- authenticated ----
    const tillId = authTill(req);
    if (tillId === null) return sendError(res, 401, { error: 'unauthorized' });
    if (revokedTokens.has(bearer(req) ?? '') || retiredTills.has(tillId))
      return sendError(res, 401, { error: 'till_revoked' });

    if (method === 'POST' && path === '/v1/events') {
      const raw = await readJson(req);
      const batch = (raw as { events?: unknown } | null | undefined)?.events;
      if (!Array.isArray(batch) || batch.length < 1 || batch.length > MAX_EVENTS_PER_BATCH) {
        return sendError(res, 400, { error: 'invalid_request' });
      }
      const body = EventsRequestSchema.safeParse(raw);
      if (!body.success) {
        // find the first invalid event for a contract-shaped 422
        const list = (raw as { events?: unknown[] } | null)?.events ?? [];
        for (const e of list) {
          const v = validateEvent(e);
          if (!v.ok) {
            const id = (e as { eventId?: string } | null)?.eventId ?? 'unknown';
            return sendError(res, 422, { error: 'invalid_event', eventId: id, issues: v.issues });
          }
        }
        return sendError(res, 422, {
          error: 'invalid_event',
          eventId: 'unknown',
          issues: ['body: malformed'],
        });
      }
      const s = store(tillId);
      for (const e of body.data.events) {
        if (e.tillId !== tillId) return sendError(res, 403, { error: 'wrong_till' });
      }
      // conflicts first, so a rejected batch stores nothing
      for (const e of body.data.events) {
        const same = s.byId.get(e.eventId);
        if (same && same.hash !== e.hash)
          return sendError(res, 409, { error: 'event_conflict', eventId: e.eventId });
        const atSeq = s.bySeq.get(e.seq);
        if (atSeq && atSeq.eventId !== e.eventId) {
          return sendError(res, 409, { error: 'seq_conflict', eventId: e.eventId });
        }
      }
      // nothing after the till's terminal event
      const sealedAt = [...s.bySeq.values()].find((e) => e.type === 'till.retired')?.seq;
      if (sealedAt !== undefined) {
        const late = body.data.events.find((e) => !s.byId.has(e.eventId) && e.seq > sealedAt);
        if (late) {
          const own = s.bySeq.get(sealedAt);
          return sendError(res, 409, {
            error: 'till_retired',
            eventId: late.eventId,
            ...(own ? { head: { seq: own.seq, hash: own.hash } } : {}),
          });
        }
      }
      if (body.data.head !== undefined) headsByTill.set(tillId, body.data.head);
      const results = body.data.events.map((e) => {
        if (s.byId.has(e.eventId)) return { eventId: e.eventId, status: 'duplicate' as const };
        s.byId.set(e.eventId, e);
        s.bySeq.set(e.seq, e);
        return { eventId: e.eventId, status: 'stored' as const };
      });
      // a stored till.retired with the whole chain behind it retires the till (like the cloud does)
      const sealed = [...s.bySeq.values()].find((e) => e.type === 'till.retired');
      if (sealed !== undefined && cursorFor(tillId).hubContiguousSeq >= sealed.seq) {
        retiredTills.add(tillId);
        const t = master.tills.find((x) => x.id === tillId);
        if (t) {
          t.status = 'retired';
          t.active = false;
        }
      }
      sendValid(
        res,
        200,
        EventsResponseSchema,
        { results, cursor: cursorFor(tillId) },
        'POST /v1/events',
      );
      return;
    }

    if (method === 'GET' && path === '/v1/tills/me/cursor') {
      sendValid(res, 200, TillCursorSchema, cursorFor(tillId), 'GET cursor');
      return;
    }

    if (method === 'GET' && path === '/v1/tills/me/events') {
      const intParam = (k: string, dflt: number): number | undefined => {
        const v = url.searchParams.get(k);
        if (v === null) return dflt;
        return /^\d+$/.test(v) ? Number(v) : undefined;
      };
      const afterSeq = intParam('afterSeq', 0);
      const limit = intParam('limit', MAX_EVENTS_PAGE);
      if (afterSeq === undefined || limit === undefined || limit < 1 || limit > MAX_EVENTS_PAGE) {
        return sendError(res, 400, { error: 'invalid_request' });
      }
      const sorted = [...store(tillId).bySeq.values()]
        .sort((a, b) => a.seq - b.seq)
        .filter((e) => e.seq > afterSeq);
      const page = sorted.slice(0, limit);
      const last = page[page.length - 1];
      const nextAfterSeq = sorted.length > limit && last ? last.seq : null;
      sendValid(res, 200, TillEventsPageSchema, { events: page, nextAfterSeq }, 'GET events');
      return;
    }

    if (method === 'GET' && path === '/v1/master') {
      const since = url.searchParams.get('since');
      if (since !== null && Number(since) === master.version) {
        res.writeHead(304).end();
        return;
      }
      sendValid(
        res,
        200,
        MasterResponseSchema,
        { version: master.version, snapshot: tillSnapshot(master, tillId as TillId) },
        'GET master',
      );
      return;
    }

    if (method === 'GET' && path === '/v1/invoices') {
      const t = url.searchParams.get('tillId');
      const documentNo = url.searchParams.get('documentNo');
      if (!t || !documentNo) return sendError(res, 400, { error: 'invalid_request' });
      const events = t === null ? [] : [...(tills.get(t)?.bySeq.values() ?? [])];
      const sale = events.find(
        (e) => e.type === 'sale.completed' && e.payload.invoice.documentNo === documentNo,
      );
      if (!sale || sale.type !== 'sale.completed')
        return sendError(res, 404, { error: 'not_found' });
      const invoiceId = sale.payload.invoice.id;
      const adjustments = events.filter(
        (e) =>
          (e.type === 'invoice.voided' && e.payload.invoiceId === invoiceId) ||
          (e.type === 'refund.issued' && e.payload.originalInvoiceId === invoiceId),
      );
      sendValid(res, 200, InvoiceLookupResponseSchema, { sale, adjustments }, 'GET invoices');
      return;
    }

    if (method === 'POST' && path === '/v1/print') {
      const body = PrintRequestSchema.safeParse(await readJson(req));
      if (!body.success) {
        return sendError(res, 400, { error: 'invalid_request', message: body.error.message });
      }
      const owner = jobTill.get(body.data.jobId);
      if (owner !== undefined && owner !== tillId) {
        return sendError(res, 409, { error: 'job_id_conflict' });
      }
      jobTill.set(body.data.jobId, tillId);
      let job = printJobs.get(body.data.jobId);
      if (!job) {
        printRequests.push(body.data);
        const state = printOutcome();
        job =
          state === 'printed'
            ? { jobId: body.data.jobId, state, kicked: body.data.kickDrawer }
            : {
                jobId: body.data.jobId,
                state,
                fault: state === 'needs_attention' ? 'paper_out' : 'timeout',
                // like the real hub: an uncertain job had its bytes written, with the kick if it carried one
                kicked: state === 'uncertain' && body.data.kickDrawer,
              };
        printJobs.set(body.data.jobId, job);
      }
      sendValid(res, 202, PrintJobStatusSchema, job, 'POST print');
      return;
    }

    const printMatch = /^\/v1\/print\/([^/]+)(\/resolve)?$/.exec(path);
    if (printMatch) {
      const jobId = decodeURIComponent(printMatch[1] ?? '');
      let job = printJobs.get(jobId);
      if (method === 'GET' && printMatch[2] === undefined) {
        if (!job || jobTill.get(jobId) !== tillId)
          return sendError(res, 404, { error: 'not_found' });
        if (settleOnGet.delete(jobId)) {
          job = { jobId, state: 'printed', kicked: false }; // a supervisor reprint never kicks
          printJobs.set(jobId, job);
        }
        sendValid(res, 200, PrintJobStatusSchema, job, 'GET print');
        return;
      }
      if (method === 'POST' && printMatch[2] !== undefined) {
        const body = PrintResolveRequestSchema.safeParse(await readJson(req));
        if (!body.success) {
          return sendError(res, 400, { error: 'invalid_request', message: body.error.message });
        }
        if (!job || jobTill.get(jobId) !== tillId)
          return sendError(res, 404, { error: 'not_found' });
        const sup = master.users.find((u) => u.id === body.data.supervisorId);
        const pinOk =
          sup !== undefined &&
          sup.active &&
          (sup.role === 'supervisor' || sup.role === 'manager') &&
          (await verifyPin(body.data.supervisorPin, sup.pinHash));
        if (!pinOk) return sendError(res, 403, { error: 'supervisor_pin_invalid' });
        if (job.state !== 'uncertain' && job.state !== 'failed') {
          return sendError(res, 409, { error: 'not_resolvable' });
        }
        const resolved: PrintJobStatus =
          body.data.action === 'reprint'
            ? { jobId, state: 'queued', kicked: false }
            : body.data.action === 'not_printed'
              ? { jobId, state: 'failed', kicked: false }
              : { jobId, state: 'printed', kicked: job.kicked };
        if (body.data.action === 'reprint') settleOnGet.add(jobId);
        printJobs.set(jobId, resolved);
        sendValid(res, 200, PrintJobStatusSchema, resolved, 'POST resolve');
        return;
      }
    }

    sendError(res, 404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/v1/')) {
      if (offline) {
        req.socket.destroy();
        return;
      }
      handleApi(req, res, url).catch((e: unknown) => {
        errors.push(`unhandled: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) send(res, 500, { error: 'fake_hub_error' });
      });
      return;
    }
    if (staticOffline) {
      req.socket.destroy();
      return;
    }
    serveStatic(url.pathname, res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    setOffline: (b) => {
      offline = b;
    },
    revokeTill(tillId) {
      for (const [t, id] of tokens) if (id === tillId) revokedTokens.add(t);
    },
    setTillStatus(tillId, status) {
      const t = master.tills.find((x) => x.id === tillId);
      if (!t) throw new Error(`unknown till ${tillId}`);
      t.status = status;
      t.active = status !== 'retired';
      master.version += 1;
    },
    heads: () => Object.fromEntries(headsByTill),
    pairRequests: () => [...pairBodies],
    setStaticOffline: (b) => {
      staticOffline = b;
    },
    events: allEvents,
    prints: () => [...printRequests],
    seedEvents(tillId, events) {
      const s = store(tillId);
      for (const e of events) {
        s.bySeq.set(e.seq, e);
        s.byId.set(e.eventId, e);
      }
    },
    setMaster(m) {
      master = structuredClone(m);
    },
    setPrintMode(m) {
      printMode = m;
    },
    contractErrors: () => [...errors],
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
