import { CoreError } from '@pos-base/core';
import type { PrintDoc, PrinterRecord } from '@pos-base/core';
import type { PrinterFault, queryStatus, sendRaw } from '@pos-base/escpos-transport';
import { PRINT_KICK_DEADLINE_MS } from '../../contract/index.js';
import type { PrintJobState, PrintJobStatus, PrintRequest } from '../../contract/index.js';
import type { Db } from '../db/open.js';
import type { Logger } from '../log.js';
import { nextDelayMs } from '../sync/backoff.js';
import { renderJob } from './render.js';

export class SourceNotSyncedError extends Error {
  constructor(public readonly sourceEventId: string) {
    super(`source event ${sourceEventId} has not synced to the hub`);
    this.name = 'SourceNotSyncedError';
  }
}
export class NotReprintableError extends Error {
  constructor(detail: string) {
    super(`job is not reprintable: ${detail}`);
    this.name = 'NotReprintableError';
  }
}
export class NotResolvableError extends Error {
  constructor(state: string) {
    super(`job in state ${state} cannot be resolved`);
    this.name = 'NotResolvableError';
  }
}

export interface PrintQueueDeps {
  send: typeof sendRaw;
  status: typeof queryStatus;
  printerFor: (tillId: string) => PrinterRecord | undefined;
  reprintDoc: (sourceEventId: string) => PrintDoc;
  now: () => Date;
  log?: Logger;
  /** needs_attention re-poll interval. Default 5000. */
  pollMs?: number;
  /** Give up on connection-level retries after this long. Default 600_000. */
  maxRetryMs?: number;
  retryBaseMs?: number;
  rand?: () => number;
}

interface Row {
  job_id: string;
  till_id: string;
  printer_id: string;
  source_event_id: string | null;
  doc: string;
  kick_drawer: number;
  state: PrintJobState;
  attempts: number;
  last_fault: PrinterFault | null;
  next_at: number;
  created_at: string;
  retry_since: number | null;
  resolved_by: string | null;
  kicked: number;
}

const toStatus = (r: Row): PrintJobStatus =>
  r.last_fault === null
    ? { jobId: r.job_id, state: r.state, kicked: r.kicked === 1 }
    : { jobId: r.job_id, state: r.state, fault: r.last_fault, kicked: r.kicked === 1 };

export class PrintQueue {
  private started = false;
  private readonly workers = new Map<string, Promise<void>>();
  private readonly sleepers = new Set<() => void>();
  private readonly pollMs: number;
  private readonly maxRetryMs: number;

  constructor(
    private readonly db: Db,
    private readonly deps: PrintQueueDeps,
  ) {
    this.pollMs = deps.pollMs ?? 5000;
    this.maxRetryMs = deps.maxRetryMs ?? 600_000;
  }

  enqueue(req: PrintRequest, tillId: string): PrintJobStatus {
    const printer = this.deps.printerFor(tillId);
    const ts = this.deps.now().toISOString();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO print_jobs
           (job_id, till_id, printer_id, source_event_id, doc, kick_drawer, state, attempts,
            next_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, 0, ?, ?)`,
      )
      .run(
        req.jobId,
        tillId,
        printer?.id ?? '',
        req.sourceEventId,
        JSON.stringify(req.doc),
        req.kickDrawer ? 1 : 0,
        ts,
        ts,
      );
    const row = this.row(req.jobId) as Row;
    if (res.changes > 0) this.kick(row.printer_id);
    return toStatus(row);
  }

  get(jobId: string): PrintJobStatus | undefined {
    const r = this.row(jobId);
    return r ? toStatus(r) : undefined;
  }

  /**
   * Read-only per-printer summary for the status page: `needs_attention` (with the fault) if any of
   * the printer's jobs is waiting on a person, `ok` if it has jobs but none need attention, and
   * `unknown` for `knownPrinterIds` that have never had a job.
   */
  printerStates(
    knownPrinterIds: string[] = [],
  ): Array<{ id: string; state: 'ok' | 'needs_attention' | 'unknown'; fault?: PrinterFault }> {
    const rows = this.db
      .prepare(
        `SELECT printer_id,
                MAX(CASE WHEN state = 'needs_attention' THEN 1 ELSE 0 END) AS attn,
                (SELECT j.last_fault FROM print_jobs j
                  WHERE j.printer_id = p.printer_id AND j.state = 'needs_attention'
                  ORDER BY j.updated_at DESC, j.rowid DESC LIMIT 1) AS fault
           FROM print_jobs p WHERE printer_id <> '' GROUP BY printer_id`,
      )
      .all() as Array<{ printer_id: string; attn: number; fault: PrinterFault | null }>;
    const byId = new Map(rows.map((r) => [r.printer_id, r]));
    const ids = [...new Set([...knownPrinterIds, ...byId.keys()])].sort();
    return ids.map((id) => {
      const r = byId.get(id);
      if (!r) return { id, state: 'unknown' as const };
      if (r.attn === 1)
        return { id, state: 'needs_attention' as const, fault: r.fault ?? 'unknown' };
      return { id, state: 'ok' as const };
    });
  }

  /** Till that submitted the job (for the route's ownership check). */
  tillOf(jobId: string): string | undefined {
    return this.row(jobId)?.till_id;
  }

  resolve(
    jobId: string,
    action: 'reprint' | 'mark_done' | 'not_printed',
    supervisorId: string,
  ): void {
    const r = this.row(jobId);
    if (!r) throw new NotResolvableError('unknown');
    if (action === 'not_printed') {
      // Final: nothing is sent to the printer (so no reprint and no drawer kick). Only an uncertain job
      // can be closed this way; a job already `failed` stays as it is, so a lost reply can be retried.
      if (r.state === 'failed') return;
      if (r.state !== 'uncertain') throw new NotResolvableError(r.state);
      this.db
        .prepare(
          `UPDATE print_jobs SET state='failed', kick_drawer=0, kicked=0, resolved_by=?, updated_at=? WHERE job_id=?`,
        )
        .run(supervisorId, this.deps.now().toISOString(), jobId);
      return;
    }
    if (r.state !== 'uncertain' && r.state !== 'failed') throw new NotResolvableError(r.state);
    const ts = this.deps.now().toISOString();
    if (action === 'mark_done') {
      this.db
        .prepare(
          `UPDATE print_jobs SET state='printed', resolved_by=?, updated_at=? WHERE job_id=?`,
        )
        .run(supervisorId, ts, jobId);
      return;
    }
    if (r.source_event_id === null) throw new NotReprintableError('no source event');
    let doc: PrintDoc;
    try {
      doc = this.deps.reprintDoc(r.source_event_id);
    } catch (e) {
      if (e instanceof CoreError && e.code === 'NOT_PRINTABLE') {
        throw new NotReprintableError(e.message);
      }
      throw e;
    }
    this.db
      .prepare(
        `UPDATE print_jobs SET doc=?, kick_drawer=0, kicked=0, state='queued', attempts=0, last_fault=NULL,
           next_at=0, retry_since=NULL, resolved_by=?, updated_at=? WHERE job_id=?`,
      )
      .run(JSON.stringify(doc), supervisorId, ts, jobId);
    this.kick(r.printer_id);
  }

  /** A job left `sending` by a crash may or may not have printed: never auto-resend. */
  recoverAfterRestart(): void {
    this.db
      .prepare(`UPDATE print_jobs SET state='uncertain', updated_at=? WHERE state='sending'`)
      .run(this.deps.now().toISOString());
  }

  start(): void {
    this.started = true;
    const ids = this.db
      .prepare(
        `SELECT DISTINCT printer_id FROM print_jobs WHERE state IN ('queued','needs_attention')`,
      )
      .all() as { printer_id: string }[];
    for (const { printer_id } of ids) this.kick(printer_id);
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const wake of [...this.sleepers]) wake();
    await Promise.all([...this.workers.values()]);
  }

  // ---- internals ----

  private row(jobId: string): Row | undefined {
    return this.db.prepare('SELECT * FROM print_jobs WHERE job_id = ?').get(jobId) as
      Row | undefined;
  }

  private kick(printerId: string): void {
    if (!this.started || this.workers.has(printerId)) return;
    const p = this.run(printerId)
      .catch((e: unknown) => this.deps.log?.error({ err: e, printerId }, 'print worker crashed'))
      .finally(() => {
        this.workers.delete(printerId);
        // A job may have been enqueued as the worker was exiting.
        if (this.started && this.head(printerId)) this.kick(printerId);
      });
    this.workers.set(printerId, p);
  }

  private head(printerId: string): Row | undefined {
    return this.db
      .prepare(
        `SELECT * FROM print_jobs WHERE printer_id = ? AND state IN ('queued','needs_attention')
          ORDER BY created_at, rowid LIMIT 1`,
      )
      .get(printerId) as Row | undefined;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        this.sleepers.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      this.sleepers.add(done);
    });
  }

  private async run(printerId: string): Promise<void> {
    while (this.started) {
      const job = this.head(printerId);
      if (!job) return;
      const wait = job.next_at - this.deps.now().getTime();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      await this.attempt(job);
    }
  }

  private set(jobId: string, patch: Partial<Row>): void {
    const cols = Object.keys(patch);
    const sql = `UPDATE print_jobs SET ${cols.map((c) => `${c}=@${c}`).join(', ')}, updated_at=@updated_at WHERE job_id=@job_id`;
    this.db
      .prepare(sql)
      .run({ ...patch, updated_at: this.deps.now().toISOString(), job_id: jobId });
  }

  private async attempt(job: Row): Promise<void> {
    const nowMs = (): number => this.deps.now().getTime();
    const printer = this.deps.printerFor(job.till_id);
    if (!printer) {
      this.deps.log?.warn(
        { jobId: job.job_id, tillId: job.till_id },
        'no receipt printer configured for till',
      );
      this.set(job.job_id, {
        state: 'needs_attention',
        last_fault: 'unknown',
        next_at: nowMs() + this.pollMs,
      });
      return;
    }
    const target = { host: printer.host, port: printer.port };

    const st = await this.deps.status(target);
    if (!st.ok && (st.fault === 'paper_out' || st.fault === 'cover_open')) {
      // Nothing was sent, so waiting and continuing cannot double-print.
      this.set(job.job_id, {
        state: 'needs_attention',
        last_fault: st.fault,
        next_at: nowMs() + this.pollMs,
      });
      return;
    }
    // Any other status failure is not authoritative; the send result decides.

    // The till gave up waiting PRINT_KICK_DEADLINE_MS after enqueue and journals no `drawer.opened`
    // for a later print, so a late attempt prints the document WITHOUT the drawer kick. Both the
    // job flag and any drawer block the till put in the doc are removed, and the row records it.
    let doc = JSON.parse(job.doc) as PrintDoc;
    let kick = job.kick_drawer === 1;
    if (nowMs() - Date.parse(job.created_at) > PRINT_KICK_DEADLINE_MS) {
      doc = doc.filter((b) => b.kind !== 'drawer');
      if (kick || doc.length !== (JSON.parse(job.doc) as PrintDoc).length) {
        kick = false;
        this.set(job.job_id, { kick_drawer: 0, doc: JSON.stringify(doc) });
        this.deps.log?.warn(
          { jobId: job.job_id },
          'print attempt after the kick deadline: drawer kick dropped',
        );
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = renderJob(doc, kick, printer.width);
    } catch (e) {
      this.deps.log?.error({ err: e, jobId: job.job_id }, 'cannot render print job');
      this.set(job.job_id, { state: 'failed', last_fault: 'unknown' });
      return;
    }

    // What the bytes carry: the job flag or a drawer block the till put in the doc (renderJob kicks once).
    const sentKick = kick || doc.some((b) => b.kind === 'drawer');
    const attempts = job.attempts + 1;
    this.set(job.job_id, { state: 'sending', attempts });
    const res = await this.deps.send(target, bytes);
    if (res.ok) {
      this.set(job.job_id, { state: 'printed', last_fault: null, kicked: sentKick ? 1 : 0 });
      return;
    }
    if (res.bytesWritten > 0) {
      // The drawer block is the last bytes of the job: only a complete write can have carried the kick.
      const kicked = sentKick && res.bytesWritten >= bytes.length ? 1 : 0;
      this.set(job.job_id, { state: 'uncertain', last_fault: res.fault, kicked });
      return;
    }
    const since = job.retry_since ?? nowMs();
    if (nowMs() - since >= this.maxRetryMs) {
      this.set(job.job_id, { state: 'failed', last_fault: res.fault, retry_since: since });
      return;
    }
    const delay = nextDelayMs(
      attempts - 1,
      this.deps.rand,
      this.deps.retryBaseMs ?? 1000,
      this.maxRetryMs,
    );
    this.set(job.job_id, {
      state: 'queued',
      last_fault: res.fault,
      retry_since: since,
      next_at: nowMs() + delay,
    });
  }
}
