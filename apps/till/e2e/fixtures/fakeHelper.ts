/**
 * Fake print helper for e2e: implements the helper contract (GET /v1/hello, POST /v1/print,
 * POST /v1/printer-status, OPTIONS with CORS + Access-Control-Allow-Private-Network) on 127.0.0.1:9123
 * (the fixed HELPER_PORT, so tests using it must not run in parallel - Playwright workers is 1).
 *
 * Modes: ok -> printed | failed -> nothing reached the printer | uncertain -> some bytes did |
 * absent -> the server is not listening at all.
 * Behaves like apps/print-helper/src/server.ts and validates every request and response with the REAL
 * contract (`@pos-base/print-helper/contract`, via src/contracts.ts):
 *  - a request with an Origin the helper does not allow -> 403 { error: 'origin_not_allowed' } (no CORS
 *    headers); a request with no Origin is allowed for GET /v1/hello only. Allowed origins: `allowedOrigins`
 *    when given, otherwise ANY origin (the e2e till runs on http://localhost:4173, which the real helper
 *    would refuse: it only accepts https://h-<id>.hub.<domain>). This is the one deliberate difference.
 *  - invalid JSON / body failing the schema -> 400 invalid_request; non-private printer host -> 400
 *    printer_not_private; body over MAX_BODY_BYTES -> 413 payload_too_large; unknown route -> 404 not_found.
 */
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { z } from 'zod';
import {
  HELPER_API_VERSION,
  HELPER_NAME,
  HELPER_PORT,
  HelperError,
  HelperHello,
  HelperPrintRequest,
  HelperPrintResult,
  PrinterStatusRequest,
  PrinterStatusResult,
  isPrivateHost,
} from '../../src/contracts';

/** Same limit as the real helper (apps/print-helper/contract MAX_BODY_BYTES). */
const MAX_BODY_BYTES = 400 * 1024;

export type HelperMode = 'ok' | 'failed' | 'uncertain' | 'absent';

export interface FakeHelperOptions {
  mode?: HelperMode;
  version?: string;
  /** Only these origins get CORS headers (default: any origin is echoed). */
  allowedOrigins?: string[];
}

export interface HelperJob {
  jobId: string;
  printer: { host: string; port: number };
  bytes: Buffer;
}

export interface FakeHelper {
  /** Jobs whose bytes reached the (fake) printer: modes ok and uncertain. Duplicates are not repeated. */
  jobs(): HelperJob[];
  /** Every /v1/print request, whatever the answer. */
  requests(): HelperPrintRequest[];
  setMode(mode: HelperMode): void;
  contractErrors(): string[];
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

/** Parsed JSON body; null when it is not JSON (the schema then rejects it); 'too_large' over the limit. */
const readJson = async (req: IncomingMessage): Promise<unknown> => {
  const text = await readBody(req);
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return 'too_large';
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export async function startFakeHelper(opts: FakeHelperOptions = {}): Promise<FakeHelper> {
  let mode: HelperMode = opts.mode ?? 'ok';
  const version = opts.version ?? '1.0.0';
  const jobs = new Map<string, HelperJob>();
  const answers = new Map<string, HelperPrintResult>();
  const requests: HelperPrintRequest[] = [];
  const errors: string[] = [];

  const originAllowed = (origin: string): boolean =>
    opts.allowedOrigins === undefined || opts.allowedOrigins.includes(origin);

  const cors = (req: IncomingMessage): Record<string, string> => {
    const origin = req.headers['origin'];
    if (typeof origin !== 'string' || !originAllowed(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-private-network': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      vary: 'Origin',
    };
  };

  const send = (req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors(req) });
    res.end(JSON.stringify(body));
  };

  const sendError = (
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    error: HelperError['error'],
    withCors = true,
  ): void => {
    const body: HelperError = { error };
    if (!HelperError.safeParse(body).success) errors.push(`error body violates contract: ${error}`);
    res.writeHead(status, { 'content-type': 'application/json', ...(withCors ? cors(req) : {}) });
    res.end(JSON.stringify(body));
  };

  const sendValid = <S extends z.ZodTypeAny>(
    req: IncomingMessage,
    res: ServerResponse,
    schema: S,
    body: unknown,
    label: string,
  ): void => {
    if (!schema.safeParse(body).success) {
      errors.push(`${label}: response violates contract`);
      send(req, res, 500, { error: 'fake_helper_contract_violation' });
      return;
    }
    send(req, res, 200, body);
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const origin = req.headers['origin'];
      if (
        typeof origin === 'string'
          ? !originAllowed(origin)
          : !(req.method === 'GET' && path === '/v1/hello')
      ) {
        sendError(req, res, 403, 'origin_not_allowed', false);
        return;
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors(req));
        res.end();
        return;
      }
      if (req.method === 'GET' && path === '/v1/hello') {
        sendValid(
          req,
          res,
          HelperHello,
          { name: HELPER_NAME, version, apiVersion: HELPER_API_VERSION, platform: 'linux' },
          'hello',
        );
        return;
      }
      if (req.method === 'POST' && path === '/v1/print') {
        const body = await readJson(req);
        if (body === 'too_large') return sendError(req, res, 413, 'payload_too_large');
        const parsed = HelperPrintRequest.safeParse(body);
        if (!parsed.success) {
          errors.push('POST /v1/print: request violates contract');
          return sendError(req, res, 400, 'invalid_request');
        }
        if (!isPrivateHost(parsed.data.printer.host)) {
          errors.push('POST /v1/print: printer host is not private');
          return sendError(req, res, 400, 'printer_not_private');
        }
        const r = parsed.data;
        requests.push(r);
        const seen = answers.get(r.jobId);
        if (seen) {
          sendValid(req, res, HelperPrintResult, { ...seen, duplicate: true }, 'print');
          return;
        }
        const status: 'printed' | 'failed' | 'uncertain' =
          mode === 'failed' ? 'failed' : mode === 'uncertain' ? 'uncertain' : 'printed';
        if (status !== 'failed') {
          jobs.set(r.jobId, {
            jobId: r.jobId,
            printer: r.printer,
            bytes: Buffer.from(r.bytesBase64, 'base64'),
          });
        }
        const result: HelperPrintResult = {
          jobId: r.jobId,
          status,
          ...(status === 'failed'
            ? { fault: 'offline' as const }
            : status === 'uncertain'
              ? { fault: 'timeout' as const }
              : {}),
          duplicate: false,
        };
        answers.set(r.jobId, result);
        sendValid(req, res, HelperPrintResult, result, 'print');
        return;
      }
      if (req.method === 'POST' && path === '/v1/printer-status') {
        const body = await readJson(req);
        if (body === 'too_large') return sendError(req, res, 413, 'payload_too_large');
        const parsed = PrinterStatusRequest.safeParse(body);
        if (!parsed.success) {
          errors.push('POST /v1/printer-status: request violates contract');
          return sendError(req, res, 400, 'invalid_request');
        }
        if (!isPrivateHost(parsed.data.printer.host)) {
          errors.push('POST /v1/printer-status: printer host is not private');
          return sendError(req, res, 400, 'printer_not_private');
        }
        sendValid(
          req,
          res,
          PrinterStatusResult,
          mode === 'failed' ? { ok: false, fault: 'offline' } : { ok: true },
          'printer-status',
        );
        return;
      }
      sendError(req, res, 404, 'not_found');
    })().catch((e: unknown) => {
      errors.push(`unhandled: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) sendError(req, res, 500, 'internal_error');
    });
  });

  // 'absent' = never listen; tests that flip mode at runtime start with ok and use close() instead.
  if (mode !== 'absent') {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(HELPER_PORT, '127.0.0.1', resolve);
    });
  }

  return {
    jobs: () => [...jobs.values()],
    requests: () => [...requests],
    setMode(m) {
      mode = m;
    },
    contractErrors: () => [...errors],
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
