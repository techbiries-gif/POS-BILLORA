import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sampleStoreMaster } from '@pos-base/core/testing';
import { StatusResponseSchema } from '../contract/index.js';
import { buildServer } from '../src/api/server.js';
import { migrate } from '../src/db/migrate.js';
import { MIGRATIONS_DIR, openDb } from '../src/db/open.js';
import { PrintQueue } from '../src/print/queue.js';
import type { PrintQueueDeps } from '../src/print/queue.js';
import { createLogger } from '../src/log.js';
import { saveStoreMaster } from '../src/master/store.js';
import { recordTillSkew } from '../src/journal/seen.js';
import { buildStatus } from '../src/status/status.js';
import type { StatusDeps } from '../src/status/status.js';
import { renderStatusPage } from '../src/status/page.js';
import type { HelperDownload } from '../src/status/page.js';
import { chainFor, freshDb } from '../test-support/fixtures.js';
import type { FreshDb } from '../test-support/fixtures.js';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const hub = { hubId: 'hub-1', hostname: 'store1.example.test' };
let f: FreshDb;

beforeEach(() => {
  f = freshDb();
  saveStoreMaster(f.db, sampleStoreMaster(), NOW);
});
afterEach(() => f.cleanup());

const insertEvents = (n: number): number[] => {
  const ids: number[] = [];
  for (const e of chainFor('till-1', n)) {
    const r = f.db
      .prepare(
        `INSERT INTO events (event_id, business_id, store_id, till_id, seq, type, business_date,
           occurred_at, actor_id, training, schema_version, prev_hash, hash, body, received_at, source)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'till')`,
      )
      .run(
        e.eventId,
        e.businessId,
        e.storeId,
        e.tillId,
        e.seq,
        e.type,
        e.businessDate,
        e.occurredAt,
        e.actorId,
        0,
        1,
        e.prevHash,
        e.hash,
        JSON.stringify(e),
        NOW.toISOString(),
      );
    ids.push(Number(r.lastInsertRowid));
  }
  return ids;
};

const queueFor = (): PrintQueue =>
  new PrintQueue(f.db, {
    printerFor: () => ({ id: 'printer-1', name: 'p', host: '127.0.0.1', port: 9100, width: 48 }),
    now: () => NOW,
  } as unknown as PrintQueueDeps);

const base = (over: Partial<StatusDeps> = {}): StatusDeps => ({
  db: f.db,
  now: () => NOW,
  hub,
  version: '1.2.3',
  clockSynced: async () => true,
  ...over,
});

describe('buildStatus', () => {
  it('pending count matches unacked, unparked events and parses with the contract', async () => {
    const ids = insertEvents(5);
    f.db.prepare('INSERT INTO event_cloud_ack (hub_seq, acked_at) VALUES (?, ?)').run(ids[0], 'x');
    f.db
      .prepare('INSERT INTO cloud_parked (hub_seq, reason, parked_at) VALUES (?, ?, ?)')
      .run(ids[1], 'r', 'x');
    const s = await buildStatus(base());
    expect(StatusResponseSchema.safeParse(s).success).toBe(true);
    expect(s.cloud.pendingEvents).toBe(3);
    expect(s.hubId).toBe('hub-1');
    expect(s.version).toBe('1.2.3');
  });

  it('prefers syncUp.state()', async () => {
    const s = await buildStatus(
      base({
        syncUp: { state: () => ({ pending: 9, lastOkAt: NOW.toISOString(), lastError: 'boom' }) },
      }),
    );
    expect(s.cloud).toEqual({ pendingEvents: 9, lastOkAt: NOW.toISOString(), lastError: 'boom' });
  });

  it('shows a printer in needs_attention with its fault', async () => {
    const q = queueFor();
    q.enqueue(
      { jobId: '11111111-1111-4111-8111-111111111111', doc: [], kickDrawer: false } as never,
      'till-1',
    );
    f.db.prepare("UPDATE print_jobs SET state='needs_attention', last_fault='paper_out'").run();
    const s = await buildStatus(
      base({ printerStates: () => q.printerStates(['printer-1', 'printer-9']) }),
    );
    expect(s.printers).toEqual([
      { id: 'printer-1', state: 'needs_attention', fault: 'paper_out' },
      { id: 'printer-9', state: 'unknown' },
    ]);
  });

  it('flags till skew of 300 s and lists open gaps and cursor', async () => {
    insertEvents(3);
    recordTillSkew(f.db, 'till-1', NOW, new Date(NOW.getTime() - 300_000).toISOString());
    f.db.prepare("INSERT INTO till_gaps VALUES ('till-1', 9, ?)").run(NOW.toISOString());
    const s = await buildStatus(base());
    const t = s.tills.find((x) => x.id === 'till-1');
    expect(t?.skewSeconds).toBe(300);
    expect(t?.skewWarning).toBe(true);
    expect(t?.openGaps).toBe(1);
    expect(t?.cursor.hubContiguousSeq).toBe(3);
  });

  it('does not flag 100 s skew', async () => {
    recordTillSkew(f.db, 'till-1', NOW, new Date(NOW.getTime() - 100_000).toISOString());
    const s = await buildStatus(base());
    expect(s.tills.find((x) => x.id === 'till-1')?.skewWarning).toBe(false);
  });

  it('lists open alerts newest first, not cleared ones', async () => {
    const ins = f.db.prepare(
      'INSERT INTO alerts (kind, detail, created_at, cleared_at) VALUES (?,?,?,?)',
    );
    ins.run('old', 'd1', '2026-12-01T00:00:00.000Z', null);
    ins.run('cloud_auth_revoked', 'credential revoked', '2026-12-06T00:00:00.000Z', null);
    ins.run('gone', 'd3', '2026-12-05T00:00:00.000Z', '2026-12-06T00:00:00.000Z');
    const s = await buildStatus(base());
    expect(s.alerts.map((a) => a.kind)).toEqual(['cloud_auth_revoked', 'old']);
  });

  it('reports cert expiry', async () => {
    const notAfter = new Date('2027-01-01T00:00:00.000Z');
    const s = await buildStatus(base({ cert: () => ({ notAfter }) }));
    expect(s.certNotAfter).toBe(notAfter.toISOString());
  });
});

describe('status page', () => {
  const page = async (
    over: Partial<StatusDeps> = {},
    hd?: () => HelperDownload[],
  ): Promise<string> =>
    renderStatusPage(await buildStatus(base(over)), {
      now: NOW,
      ...(hd ? { helperDownloads: hd } : {}),
    });

  it('renders without script, shows hub address and pairing help', async () => {
    const html = await page();
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('https://store1.example.test');
    expect(html).toMatch(/pairing code/i);
    expect(html).toContain('Print helper downloads are listed after the first release');
  });

  it('lists helper downloads', async () => {
    const html = await page({}, () => [
      { platform: 'android', version: '1.0.0', url: '/downloads/h.apk' },
    ]);
    expect(html).toContain('href="/downloads/h.apk"');
  });

  it('shows clockSynced:false prominently', async () => {
    expect(await page({ clockSynced: async () => false })).toContain('CLOCK NOT SYNCHRONISED');
    expect(await page()).not.toContain('CLOCK NOT SYNCHRONISED');
  });

  it('flags a cert with < 14 days left, not one with more', async () => {
    const soon = new Date(NOW.getTime() + 10 * 86_400_000);
    const later = new Date(NOW.getTime() + 60 * 86_400_000);
    expect(await page({ cert: () => ({ notAfter: soon }) })).toContain('certificate expires soon');
    expect(await page({ cert: () => ({ notAfter: later }) })).not.toContain(
      'certificate expires soon',
    );
  });

  it('shows cloud_auth_revoked alert, printer fault and skew warning, escaped', async () => {
    f.db
      .prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?,?,?)')
      .run('cloud_auth_revoked', '<b>x</b>', NOW.toISOString());
    recordTillSkew(f.db, 'till-1', NOW, new Date(NOW.getTime() - 300_000).toISOString());
    const html = await page({
      printerStates: () => [{ id: 'printer-1', state: 'needs_attention', fault: 'paper_out' }],
    });
    expect(html).toContain('cloud_auth_revoked');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
    expect(html).toContain('paper_out');
    expect(html).toMatch(/clock skew/i);
  });

  it('shows every time in Manila (UTC+08:00), not UTC', async () => {
    f.db
      .prepare('INSERT INTO alerts (kind, detail, created_at) VALUES (?,?,?)')
      .run('gap', 'late', '2026-12-07T17:30:00.000Z');
    const html = await page({
      syncUp: {
        state: () => ({ pending: 0, lastOkAt: '2026-12-07T04:34:56.000Z', lastError: '' }),
      },
      cert: () => ({ notAfter: new Date('2027-03-07T16:30:00.000Z') }),
    });
    expect(html).toContain('2026-12-08 01:30'); // alert created_at
    expect(html).toContain('Last successful sync: 2026-12-07 12:34');
    expect(html).toContain('2027-03-08 00:30'); // cert not-after
    expect(html).not.toContain('2026-12-07T17:30');
  });
});

describe('routes', () => {
  const log = createLogger({ level: 'silent' });

  it('GET /v1/status, /hub and /readyz on the server', async () => {
    const app = buildServer({
      log,
      db: f.db,
      now: () => NOW,
      hub,
      version: '9.9.9',
      queue: queueFor(),
      clockSynced: async () => true,
    });
    const r = await app.inject({ url: '/v1/status' });
    expect(r.statusCode).toBe(200);
    expect(StatusResponseSchema.safeParse(r.json()).success).toBe(true);
    const h = await app.inject({ url: '/hub' });
    expect(h.statusCode).toBe(200);
    expect(h.headers['content-type']).toContain('text/html');
    expect((await app.inject({ url: '/readyz' })).json()).toEqual({ ready: true });
    await app.close();
  });

  it('/readyz is 503 before migrate and 200 after', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ready-'));
    const db = openDb(path.join(dir, 'x.sqlite'));
    const app = buildServer({ log, db, hub, version: '1' });
    const before = await app.inject({ url: '/readyz' });
    expect(before.statusCode).toBe(503);
    const body = before.json() as { ready: boolean; pending: string[] };
    expect(body.ready).toBe(false);
    expect(body.pending.length).toBeGreaterThan(0);
    migrate(db, MIGRATIONS_DIR);
    expect((await app.inject({ url: '/readyz' })).statusCode).toBe(200);
    await app.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('unknown /v1 path stays JSON 404 with till static registered', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-dist-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html>till</html>');
    const app = buildServer({
      log,
      db: f.db,
      hub,
      version: '1',
      tillDistDir: dir,
      downloadsDir: dir,
    });
    const r = await app.inject({ url: '/v1/unknown' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
    expect((await app.inject({ url: '/till/page' })).body).toContain('till');
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
