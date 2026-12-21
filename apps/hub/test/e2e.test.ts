import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pairingCodeHash, printDocFor, verifyChain } from '@pos-base/core';
import type { Cart, Invoice, StoreMasterData } from '@pos-base/core';
import { sampleCarts, sampleStoreMaster } from '@pos-base/core/testing';
import { decodeEscPos, startPrinterSim } from '@pos-base/escpos-transport/test-support';
import type { PrinterSim } from '@pos-base/escpos-transport/test-support';
import { startHub } from '../src/app.js';
import type { RunningHub } from '../src/app.js';
import type { HubConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import { renderJob } from '../src/print/render.js';
import { FakeCloud } from '../test-support/fake-cloud.js';
import { startHelper } from '../../print-helper/test-support/start-helper.js';
import type { RunningHelper } from '../../print-helper/test-support/start-helper.js';
import { HelperClient, HubHttp, TillClient } from '../test-support/till-client.js';

/**
 * Task 26: LAN end-to-end. The hub runs in-process (so it can share the in-memory FakeCloud) over
 * real HTTPS with a self-signed cert; printers are real TCP simulators; tills are scripted HTTP
 * clients. Each till has its own real `apps/print-helper` process (started from source). The
 * helper refuses loopback printers, so the simulators bind to this machine's private IPv4; the
 * test is skipped (with a notice) when there is none.
 */
const HOST = 'hub.example.test';
const HELPER_HUB_DOMAIN = 'example.test';

/** First non-internal RFC 1918 IPv4 of this machine (the helper only prints to private hosts). */
const firstPrivateIPv4 = (): string | undefined => {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [o1 = 0, o2 = 0] = a.address.split('.').map(Number);
      if (o1 === 10 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168)) {
        return a.address;
      }
    }
  }
  return undefined;
};
const PRINTER_IP = firstPrivateIPv4();
if (PRINTER_IP === undefined) {
  console.warn('hub e2e skipped: no private IPv4 address for the printer simulators');
}
const CODES = ['7K3M-9QXA', '4H2N-8WZB'] as const;
const DATE = '2026-12-05';
const STANDALONE_SALES = 20;

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

/** The plain (no drawer block) doc the hub path submits for a till's event. */
const plainDoc = (till: TillClient, eventId: string): ReturnType<typeof printDocFor> => {
  const event = till.journal.find((e) => e.eventId === eventId);
  if (!event) throw new Error('unknown event');
  const invoices = till.journal.flatMap((e) =>
    e.type === 'sale.completed' ? [e.payload.invoice] : [],
  );
  return printDocFor(
    event,
    {
      master: till.master,
      invoiceById: (id: string): Invoice | undefined => invoices.find((i) => i.id === id),
    },
    { reprint: false },
  );
};

const countOps = (bytes: Uint8Array, op: string): number =>
  decodeEscPos(bytes).filter((o) => o.op === op).length;

let dir: string;
let cloud: FakeCloud;
let hub: RunningHub | undefined;
let config: HubConfig;
let httpsPort: number;
let httpPort: number;
let sims: PrinterSim[] = [];
let helpers: RunningHelper[] = [];
let http: HubHttp;
const log = createLogger({ level: 'silent' });
const startOnHub = async (): Promise<RunningHub> =>
  startHub(config, { log, cloud, clockSynced: async () => true });

beforeAll(async () => {
  if (PRINTER_IP === undefined) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-e2e-'));
  const tls = path.join(dir, 'data', 'tls');
  fs.mkdirSync(tls, { recursive: true });
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '90',
      '-subj',
      `/CN=${HOST}`,
      '-addext',
      `subjectAltName=DNS:${HOST}`,
      '-keyout',
      path.join(tls, 'hub.key'),
      '-out',
      path.join(tls, 'hub.crt'),
    ],
    { stdio: 'ignore' },
  );
  sims = [await startPrinterSim({ host: PRINTER_IP }), await startPrinterSim({ host: PRINTER_IP })];
  helpers = await Promise.all([
    startHelper({ hubDomain: HELPER_HUB_DOMAIN }),
    startHelper({ hubDomain: HELPER_HUB_DOMAIN }),
  ]);
  httpsPort = await freePort();
  httpPort = await freePort();
  config = {
    dataDir: path.join(dir, 'data'),
    httpsPort,
    httpPort,
    tillDistDir: path.join(dir, 'dist'),
    downloadsDir: path.join(dir, 'dl'),
    updateWindow: { start: '02:00', end: '05:00' },
    releaseChannel: 'stable',
    hub: { hubId: 'hub-1', storeId: 'store-1', businessId: 'biz-1', hostname: HOST },
  };
  http = new HubHttp(httpsPort, path.join(tls, 'hub.crt'), HOST);

  const m: StoreMasterData = sampleStoreMaster();
  m.version = 1;
  const t1 = m.tills[0];
  const p1 = m.printers[0];
  if (!t1 || !p1) throw new Error('fixture shape');
  m.printers = [
    { ...p1, id: 'printer-1', host: PRINTER_IP, port: sims[0]!.port },
    { ...p1, id: 'printer-2', name: 'Receipt printer 2', host: PRINTER_IP, port: sims[1]!.port },
  ];
  m.tills = [
    t1,
    { ...t1, id: 'till-2' as typeof t1.id, min: 'MIN-0002', receiptPrinterId: 'printer-2' },
  ];
  const exp = '2099-01-01T00:00:00.000+08:00';
  m.tillPairing = [
    { tillId: 'till-1', codeHash: pairingCodeHash(CODES[0]), expiresAt: exp },
    { tillId: 'till-2', codeHash: pairingCodeHash(CODES[1]), expiresAt: exp },
  ];
  cloud = new FakeCloud();
  cloud.setMaster(m);
  hub = await startOnHub();
});

afterAll(async () => {
  await hub?.stop();
  await http?.close();
  for (const h of helpers) await h.stop();
  for (const s of sims) await s.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('LAN end to end', () => {
  it.skipIf(PRINTER_IP === undefined)(
    'pairs, prints through the hub, survives a hub outage with helper printing, merges and reconciles',
    async () => {
      expect(hub?.mode).toBe('https');
      const [sim1, sim2] = sims as [PrinterSim, PrinterSim];
      const [hA, hB] = helpers as [RunningHelper, RunningHelper];
      const helperA = new HelperClient(hA.url, hA.origin);
      const helperB = new HelperClient(hB.url, hB.origin);
      const tillA = new TillClient(http, '2026-12-05T09:00:00.000Z', helperA);
      const tillB = new TillClient(http, '2026-12-05T09:00:00.000Z', helperB);

      // Master data arrives from the (fake) cloud asynchronously after boot; pair once it has.
      await vi.waitFor(async () => void (await tillA.pair(CODES[0])), {
        timeout: 5000,
        interval: 50,
      });
      await tillB.pair(CODES[1]);
      expect(tillA.tillId).toBe('till-1');
      expect(tillB.tillId).toBe('till-2');
      // A code is single-use.
      await expect(
        new TillClient(http, '2026-12-05T09:00:00.000Z', helperA).pair(CODES[0]),
      ).rejects.toThrow(/403/);

      // Master data reaches the tills, each with its own printer.
      await tillA.fetchMaster();
      await tillB.fetchMaster();
      expect(tillA.master.receiptPrinter?.port).toBe(sim1.port);
      expect(tillB.master.receiptPrinter?.port).toBe(sim2.port);
      expect(tillA.master.receiptPrinter?.host).toBe(PRINTER_IP);

      const carts = Object.values(sampleCarts()) as Cart[];
      const cartAt = (i: number): Cart => structuredClone(carts[i % carts.length]!);

      // ---- Hub up: till A sells 3, prints each via the hub, drawer kicked each time ----
      tillA.openDay();
      tillB.openDay();
      for (let i = 0; i < 3; i++) {
        const sale = tillA.sell(cartAt(i));
        await tillA.printViaHub(sale);
      }
      await tillA.sync();
      await tillB.sync();
      expect(sim1.jobs()).toHaveLength(3);
      expect(sim1.jobs().reduce((n, j) => n + countOps(j, 'drawer'), 0)).toBe(3);
      expect(sim1.jobs().reduce((n, j) => n + countOps(j, 'cut'), 0)).toBe(3);
      for (const [i, p] of tillA.hubPrints.entries()) {
        expect(Buffer.from(sim1.jobs()[i]!).equals(Buffer.from(renderJob(p.doc, true, 48)))).toBe(
          true,
        );
      }
      expect(sim2.jobs()).toHaveLength(0);
      const upCursor = await tillA.cursor();
      expect(upCursor.hubContiguousSeq).toBe(tillA.journal.length);

      // ---- Hub killed: tills keep selling and print through their helpers ----
      await hub!.stop();
      hub = undefined;
      await expect(tillA.cursor()).rejects.toThrow();
      await expect(tillB.sync()).rejects.toThrow();

      for (const till of [tillA, tillB]) {
        for (let i = 0; i < STANDALONE_SALES; i++) {
          const sale = till.sell(cartAt(i + 1));
          const res = await till.printViaHelper(sale);
          expect(res).toMatchObject({ status: 'printed', duplicate: false });
        }
      }
      expect(sim1.jobs()).toHaveLength(3 + STANDALONE_SALES);
      expect(sim2.jobs()).toHaveLength(STANDALONE_SALES);

      // Byte identity: each helper print equals what the hub renders for the same doc.
      const helperJobs: Array<[PrinterSim, number, TillClient]> = [
        [sim1, 3, tillA],
        [sim2, 0, tillB],
      ];
      for (const [sim, offset, till] of helperJobs) {
        expect(till.helperPrints).toHaveLength(STANDALONE_SALES);
        for (const [i, p] of till.helperPrints.entries()) {
          const sent = Buffer.from(sim.jobs()[offset + i]!);
          expect(sent.equals(Buffer.from(p.bytes))).toBe(true);
          // The plain doc (no drawer block) rendered by the hub path with kickDrawer=true is identical.
          const plain = plainDoc(till, p.eventId);
          expect(sent.equals(Buffer.from(renderJob(plain, true, 48)))).toBe(true);
        }
        expect(
          sim
            .jobs()
            .slice(offset)
            .reduce((n, j) => n + countOps(j, 'drawer'), 0),
        ).toBe(STANDALONE_SALES);
      }
      // Helper idempotency: a retried jobId is not printed again.
      const first = tillA.helperPrints[0]!;
      const again = await helperA.print({
        jobId: first.jobId,
        printer: { host: PRINTER_IP!, port: sim1.port },
        bytes: first.bytes,
      });
      expect(again).toMatchObject({ status: 'printed', duplicate: true });
      expect(sim1.jobs()).toHaveLength(3 + STANDALONE_SALES);

      // ---- Hub restarted: tills reconnect and merge ----
      hub = await startOnHub();
      const zA = tillA.closeDay(DATE);
      const zB = tillB.closeDay(DATE);
      const curA = await tillA.sync();
      const curB = await tillB.sync();
      expect(curA.hubContiguousSeq).toBe(tillA.journal.length);
      expect(curB.hubContiguousSeq).toBe(tillB.journal.length);
      expect(curA.missing).toEqual([]);

      // Hub has every event, including the helper print results.
      for (const till of [tillA, tillB]) {
        const res = await http.call<{ events: unknown[]; nextAfterSeq: number | null }>(
          'GET',
          '/v1/tills/me/events?afterSeq=0&limit=500',
          { token: till.token },
        );
        expect(res.json.events).toEqual(till.journal);
        expect(verifyChain(till.journal)).toEqual({ ok: true });
        const helperResults = till.journal.filter(
          (e) => e.type === 'print.result' && e.payload.via === 'helper',
        );
        expect(helperResults).toHaveLength(STANDALONE_SALES);
      }
      expect(
        tillA.journal.filter((e) => e.type === 'print.result' && e.payload.via === 'hub'),
      ).toHaveLength(3);

      // Cloud receives everything exactly once, and the cursors report the cloud ack.
      const all = [...tillA.journal, ...tillB.journal];
      await vi.waitFor(() => expect(cloud.events()).toHaveLength(all.length), {
        timeout: 8000,
        interval: 50,
      });
      const cloudIds = cloud.events().map((e) => e.eventId);
      expect(new Set(cloudIds).size).toBe(all.length);
      expect([...cloudIds].sort()).toEqual(all.map((e) => e.eventId).sort());
      await vi.waitFor(
        async () => {
          for (const till of [tillA, tillB]) {
            const c = await till.cursor();
            const max = till.journal[till.journal.length - 1]!.seq;
            expect(c).toMatchObject({ hubContiguousSeq: max, cloudAckedSeq: max, missing: [] });
          }
        },
        { timeout: 8000, interval: 50 },
      );

      // Z reading recomputed by the hub equals the till's own Z.
      for (const [till, z] of [
        [tillA, zA],
        [tillB, zB],
      ] as const) {
        const res = await http.call<{ kind: string; reading: unknown; matches: boolean }>(
          'GET',
          `/v1/reports/reading?tillId=${till.tillId}&businessDate=${DATE}&kind=z`,
          { headers: { 'x-supervisor': 'user-2001:1470' } },
        );
        expect(res.status).toBe(200);
        expect(res.json.matches).toBe(true);
        expect(res.json.reading).toEqual(JSON.parse(JSON.stringify(z)));
      }
    },
    30_000,
  );
});
