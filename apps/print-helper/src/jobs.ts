import { mkdirSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { PRINTER_FAULTS, type HelperPrintResult } from '../contract/index.js';
import type { Logger } from './log.js';

export const JOB_CAP = 1000;

const StoredJobSchema = z.object({
  jobId: z.string().min(1),
  status: z.enum(['printed', 'failed', 'uncertain']),
  fault: PRINTER_FAULTS.optional(),
  at: z.string(),
});
/** What is kept per job: never bytes or text. */
export type StoredJob = {
  jobId: string;
  status: HelperPrintResult['status'];
  fault?: z.infer<typeof PRINTER_FAULTS> | undefined;
  at: string;
};

/**
 * Last N job results (idempotency), persisted to `<dataDir>/jobs.json` after every change via
 * temp file + rename. Writes are serialised. In-flight jobs are tracked as promises.
 */
export class JobStore {
  private readonly map = new Map<string, StoredJob>();
  private readonly inflight = new Map<string, Promise<StoredJob>>();
  private chain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly log: Logger,
    private readonly cap: number,
  ) {}

  /** Missing or corrupt file: starts empty (corrupt logs a warning). */
  static load(dataDir: string, log: Logger, opts: { cap?: number } = {}): JobStore {
    mkdirSync(dataDir, { recursive: true });
    const store = new JobStore(path.join(dataDir, 'jobs.json'), log, opts.cap ?? JOB_CAP);
    let text: string;
    try {
      text = readFileSync(store.file, 'utf8');
    } catch {
      return store;
    }
    const parsed = z.array(StoredJobSchema).safeParse(safeJson(text));
    if (!parsed.success) {
      log.warn('jobs.json unreadable; starting empty');
      return store;
    }
    for (const j of parsed.data.slice(-store.cap)) store.map.set(j.jobId, clean(j));
    return store;
  }

  get size(): number {
    return this.map.size;
  }

  get(jobId: string): StoredJob | undefined {
    return this.map.get(jobId);
  }

  getInflight(jobId: string): Promise<StoredJob> | undefined {
    return this.inflight.get(jobId);
  }

  /** Registers a running job; cleared when it settles. Call synchronously after `get` misses. */
  track(jobId: string, p: Promise<StoredJob>): void {
    this.inflight.set(jobId, p);
    const clear = () => {
      if (this.inflight.get(jobId) === p) this.inflight.delete(jobId);
    };
    p.then(clear, clear);
  }

  /** Stores (or replaces) a result as the newest entry, evicts the oldest, and persists. */
  put(job: StoredJob): Promise<void> {
    this.map.delete(job.jobId);
    this.map.set(job.jobId, clean(job));
    while (this.map.size > this.cap) {
      const oldest = this.map.keys().next();
      if (oldest.done === true) break;
      this.map.delete(oldest.value);
    }
    const snapshot = JSON.stringify([...this.map.values()]);
    const next = this.chain.then(() => this.write(snapshot));
    this.chain = next.catch(() => undefined);
    return next.catch((e: unknown) => {
      this.log.error('jobs.json write failed', {
        error: e instanceof Error ? e.message : String(e),
      });
    });
  }

  private async write(snapshot: string): Promise<void> {
    const tmp = `${this.file}.${String(process.pid)}.tmp`;
    await fs.writeFile(tmp, snapshot);
    await fs.rename(tmp, this.file);
  }
}

function clean(j: StoredJob): StoredJob {
  return {
    jobId: j.jobId,
    status: j.status,
    ...(j.fault !== undefined ? { fault: j.fault } : {}),
    at: j.at,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
