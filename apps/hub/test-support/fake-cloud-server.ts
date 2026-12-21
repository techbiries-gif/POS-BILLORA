/**
 * A FakeCloud that outlives the hub process: the test process hosts it over HTTP (one POST
 * endpoint per CloudClient method, JSON) and the hub child talks to it through `RemoteCloud`.
 * Errors cross the wire as `{error:{kind,message,status}}` and come back as the same classes.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { JournalEvent, StoreMasterData } from '@pos-base/core';
import type { HubCredentials, MasterDataResponse, PushResult } from '@pos-base/cloud-contract';
import {
  CloudAuthRevokedError,
  CloudRejectedError,
  CloudUnavailableError,
  type CloudClient,
  type ReleaseInfo,
  type TillReport,
} from '../src/cloud/client.js';
import { FakeCloud } from './fake-cloud.js';

interface WireError {
  kind: 'unavailable' | 'rejected' | 'revoked';
  message: string;
  status?: number;
}

const toWire = (err: unknown): WireError => {
  if (err instanceof CloudAuthRevokedError) return { kind: 'revoked', message: err.message };
  if (err instanceof CloudRejectedError) {
    return {
      kind: 'rejected',
      message: err.message,
      ...(err.status !== undefined ? { status: err.status } : {}),
    };
  }
  return { kind: 'unavailable', message: err instanceof Error ? err.message : String(err) };
};

const fromWire = (e: WireError): Error => {
  if (e.kind === 'revoked') return new CloudAuthRevokedError(e.message);
  if (e.kind === 'rejected') return new CloudRejectedError(e.message, e.status);
  return new CloudUnavailableError(e.message);
};

type Json = Record<string, unknown>;

const readBody = (req: http.IncomingMessage): Promise<Json> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('error', reject);
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      resolve(text === '' ? {} : (JSON.parse(text) as Json));
    });
  });

export interface FakeCloudServer {
  /** `http://127.0.0.1:<port>` */
  url: string;
  port: number;
  cloud: FakeCloud;
  /** Stop listening (hub calls then fail as `CloudUnavailableError`). */
  stop(): Promise<void>;
}

/** Host `cloud` (a new FakeCloud unless given) over HTTP. `master` is installed with `setMaster`. */
export const startFakeCloudServer = async (opts: {
  master?: StoreMasterData;
  port?: number;
  cloud?: FakeCloud;
}): Promise<FakeCloudServer> => {
  const cloud = opts.cloud ?? new FakeCloud();
  if (opts.master) cloud.setMaster(opts.master);

  const handlers: Record<string, (a: Json) => Promise<unknown>> = {
    claim: (a) => cloud.claim(a.claimCode as string),
    pullMaster: (a) => cloud.pullMaster(a.knownVersion as number),
    pushEvents: (a) => cloud.pushEvents(a.events as JournalEvent[]),
    fetchEvents: (a) => cloud.fetchEvents(a.afterCloudSeq as number, a.limit as number),
    tillCursors: () => cloud.tillCursors(),
    reportTills: async (a) => cloud.reportTills(a.reports as TillReport[]),
    setLanIp: async (a) => cloud.setLanIp(a.ip as string),
    setAcmeTxt: async (a) => cloud.setAcmeTxt(a.value as string),
    clearAcmeTxt: async (a) => cloud.clearAcmeTxt(a.value as string),
    latestRelease: (a) => cloud.latestRelease(a.channel as string),
    uploadSnapshot: async (a) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-cloud-up-'));
      const file = path.join(dir, 'snapshot');
      try {
        fs.writeFileSync(file, Buffer.from(a.bytesBase64 as string, 'base64'));
        await cloud.uploadSnapshot(a.name as string, file);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    downloadRelease: async (a) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-cloud-dl-'));
      const file = path.join(dir, 'release');
      try {
        await cloud.downloadRelease(a.path as string, file);
        return { bytesBase64: fs.readFileSync(file).toString('base64') };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };

  const server = http.createServer((req, res) => {
    const send = (code: number, body: unknown): void => {
      const text = JSON.stringify(body ?? null);
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(text);
    };
    const method = (req.url ?? '').replace(/^\/cloud\//, '');
    const handler = req.method === 'POST' ? handlers[method] : undefined;
    if (!handler)
      return send(404, { error: { kind: 'rejected', message: 'no such method', status: 404 } });
    readBody(req)
      .then((args) => handler(args))
      .then((result) => send(200, { result: result ?? null }))
      .catch((err: unknown) => send(200, { error: toWire(err) }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    cloud,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};

/** CloudClient over the fake cloud server; any transport failure is `CloudUnavailableError`. */
export class RemoteCloud implements CloudClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 10_000,
  ) {}

  private async rpc<T>(method: string, args: Json = {}): Promise<T> {
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}/cloud/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      throw new CloudUnavailableError(
        `fake cloud unreachable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let body: { result?: T; error?: WireError };
    try {
      body = JSON.parse(text) as { result?: T; error?: WireError };
    } catch {
      throw new CloudUnavailableError('fake cloud sent a non-JSON answer');
    }
    if (body.error) throw fromWire(body.error);
    return body.result as T;
  }

  claim(claimCode: string): Promise<HubCredentials> {
    return this.rpc('claim', { claimCode });
  }
  pullMaster(knownVersion: number): Promise<MasterDataResponse> {
    return this.rpc('pullMaster', { knownVersion });
  }
  pushEvents(events: JournalEvent[]): Promise<PushResult[]> {
    return this.rpc('pushEvents', { events });
  }
  fetchEvents(
    afterCloudSeq: number,
    limit: number,
  ): Promise<{ events: JournalEvent[]; next: number | null }> {
    return this.rpc('fetchEvents', { afterCloudSeq, limit });
  }
  tillCursors(): Promise<Array<{ tillId: string; contiguousSeq: number }>> {
    return this.rpc('tillCursors');
  }
  async reportTills(reports: TillReport[]): Promise<void> {
    await this.rpc('reportTills', { reports });
  }
  async uploadSnapshot(name: string, file: string): Promise<void> {
    await this.rpc('uploadSnapshot', {
      name,
      bytesBase64: fs.readFileSync(file).toString('base64'),
    });
  }
  async setLanIp(ip: string): Promise<void> {
    await this.rpc('setLanIp', { ip });
  }
  async setAcmeTxt(value: string): Promise<void> {
    await this.rpc('setAcmeTxt', { value });
  }
  async clearAcmeTxt(value: string): Promise<void> {
    await this.rpc('clearAcmeTxt', { value });
  }
  latestRelease(channel: string): Promise<ReleaseInfo | null> {
    return this.rpc('latestRelease', { channel });
  }
  async downloadRelease(p: string, toFile: string): Promise<void> {
    const { bytesBase64 } = await this.rpc<{ bytesBase64: string }>('downloadRelease', { path: p });
    fs.mkdirSync(path.dirname(toFile), { recursive: true });
    fs.writeFileSync(toFile, Buffer.from(bytesBase64, 'base64'));
  }
}
