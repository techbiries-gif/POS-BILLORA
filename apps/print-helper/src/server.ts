import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  HELPER_API_VERSION,
  HELPER_NAME,
  HelperPrintRequest,
  MAX_BODY_BYTES,
  PrinterStatusRequest,
  isHubOrigin,
  isPrivateHost,
  type HelperError,
  type HelperHello,
  type HelperPrintResult,
  type PrinterStatusResult,
} from '../contract/index.js';
import type { HelperConfig } from './config.js';
import type { Logger } from './log.js';

export interface ServerHandlers {
  print?(req: HelperPrintRequest): Promise<HelperPrintResult>;
  printerStatus?(req: PrinterStatusRequest): Promise<PrinterStatusResult>;
}

export interface ServerDeps {
  config: HelperConfig;
  version: string;
  platform: HelperHello['platform'];
  log: Logger;
  handlers?: ServerHandlers;
}

const REQUEST_TIMEOUT_MS = 30_000;

type Body = HelperError | HelperHello | HelperPrintResult | PrinterStatusResult;

function send(res: http.ServerResponse, status: number, body: Body | null, close = false): void {
  if (body === null) {
    res.writeHead(status, close ? { connection: 'close' } : {});
    res.end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(json),
    ...(close ? { connection: 'close' } : {}),
  });
  res.end(json);
}

type ReadResult = { ok: true; text: string } | { ok: false };

/** Reads the request body, counting while streaming; gives up once over the limit. */
function readBody(req: http.IncomingMessage): Promise<ReadResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        over = true;
        chunks.length = 0;
        resolve({ ok: false });
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!over) resolve({ ok: true, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', () => resolve({ ok: false }));
  });
}

/** After a 413 we answer and close; keep draining briefly so the client can read the answer. */
function closeAfterReply(req: http.IncomingMessage, res: http.ServerResponse): void {
  req.resume();
  const t = setTimeout(() => req.socket.destroy(), 2000);
  t.unref();
  res.on('close', () => clearTimeout(t));
}

export function createServer(deps: ServerDeps): http.Server {
  const { config, version, platform, log, handlers = {} } = deps;

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      log.error('unhandled', { error: e instanceof Error ? e.message : String(e) });
      if (!res.headersSent) send(res, 500, { error: 'internal_error' });
      else res.destroy();
    });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = REQUEST_TIMEOUT_MS;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? '';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

    res.on('finish', () =>
      log.info('request', { method, path: pathname, status: res.statusCode, origin }),
    );

    // Origin gate, applied before routing.
    if (origin !== undefined) {
      if (!isHubOrigin(origin, config.hubDomain)) {
        send(res, 403, { error: 'origin_not_allowed' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!(method === 'GET' && pathname === '/v1/hello')) {
      send(res, 403, { error: 'origin_not_allowed' });
      return;
    }

    if (method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      res.setHeader('Access-Control-Allow-Headers', 'content-type');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
      send(res, 204, null);
      return;
    }

    if (method === 'GET' && pathname === '/v1/hello') {
      send(res, 200, { name: HELPER_NAME, version, apiVersion: HELPER_API_VERSION, platform });
      return;
    }

    const isPrint = method === 'POST' && pathname === '/v1/print' && handlers.print !== undefined;
    const isStatus =
      method === 'POST' &&
      pathname === '/v1/printer-status' &&
      handlers.printerStatus !== undefined;
    if (!isPrint && !isStatus) {
      send(res, 404, { error: 'not_found' });
      return;
    }

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      send(res, 413, { error: 'payload_too_large' }, true);
      closeAfterReply(req, res);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      send(res, 413, { error: 'payload_too_large' }, true);
      closeAfterReply(req, res);
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(body.text);
    } catch {
      send(res, 400, { error: 'invalid_request' });
      return;
    }

    if (isPrint && handlers.print) {
      const parsed = HelperPrintRequest.safeParse(json);
      if (!parsed.success) {
        send(res, 400, { error: 'invalid_request' });
        return;
      }
      if (!isPrivateHost(parsed.data.printer.host)) {
        send(res, 400, { error: 'printer_not_private' });
        return;
      }
      send(res, 200, await handlers.print(parsed.data));
      return;
    }
    if (isStatus && handlers.printerStatus) {
      const parsed = PrinterStatusRequest.safeParse(json);
      if (!parsed.success) {
        send(res, 400, { error: 'invalid_request' });
        return;
      }
      if (!isPrivateHost(parsed.data.printer.host)) {
        send(res, 400, { error: 'printer_not_private' });
        return;
      }
      send(res, 200, await handlers.printerStatus(parsed.data));
    }
  }

  return server;
}

/** Listens and resolves with the bound address. Always pass `127.0.0.1`, never `0.0.0.0`. */
export function listen(server: http.Server, port: number, host: '127.0.0.1'): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address() as AddressInfo);
    });
  });
}
