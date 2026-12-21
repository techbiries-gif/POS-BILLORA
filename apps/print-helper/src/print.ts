import { queryStatus, sendRaw } from '@pos-base/escpos-transport';
import type { HelperPrintResult } from '../contract/index.js';
import type { StoredJob, JobStore } from './jobs.js';
import type { Logger } from './log.js';
import type { ServerHandlers } from './server.js';

export interface PrintDeps {
  jobs: JobStore;
  log: Logger;
  send?: typeof sendRaw;
  status?: typeof queryStatus;
  now?: () => Date;
  sendOpts?: { connectTimeoutMs?: number; writeTimeoutMs?: number };
  statusOpts?: { timeoutMs?: number };
}

const toResult = (j: StoredJob, duplicate: boolean): HelperPrintResult => ({
  jobId: j.jobId,
  status: j.status,
  ...(j.fault !== undefined ? { fault: j.fault } : {}),
  duplicate,
});

export function createPrintHandlers(deps: PrintDeps): ServerHandlers {
  const { jobs, log } = deps;
  const send = deps.send ?? sendRaw;
  const status = deps.status ?? queryStatus;
  const now = deps.now ?? (() => new Date());
  const sendOpts = deps.sendOpts ?? {};
  const statusOpts = deps.statusOpts ?? {};

  async function run(
    jobId: string,
    target: { host: string; port: number },
    bytes: Uint8Array,
  ): Promise<StoredJob> {
    const st = await status(target, statusOpts);
    let job: StoredJob;
    if (!st.ok) {
      job = { jobId, status: 'failed', fault: st.fault, at: now().toISOString() };
    } else {
      // Provisional record: a crash during the send must never lead to a second original.
      await jobs.put({ jobId, status: 'uncertain', fault: 'unknown', at: now().toISOString() });
      const r = await send(target, bytes, sendOpts);
      if (r.ok) job = { jobId, status: 'printed', at: now().toISOString() };
      else
        job = {
          jobId,
          status: r.bytesWritten > 0 ? 'uncertain' : 'failed',
          fault: r.fault,
          at: now().toISOString(),
        };
    }
    await jobs.put(job);
    return job;
  }

  return {
    async print(req) {
      const { jobId, printer } = req;
      const target = `${printer.host}:${String(printer.port)}`;
      const line = (j: StoredJob, size: number, duplicate: boolean) =>
        log.info('print', {
          jobId,
          printer: target,
          status: j.status,
          fault: j.fault,
          bytes: size,
          duplicate,
        });
      const size = Math.floor((req.bytesBase64.length * 3) / 4);

      // In-flight first: the provisional record would otherwise answer "uncertain" while the
      // first send is still running.
      const running = jobs.getInflight(jobId);
      if (running) {
        const j = await running;
        line(j, size, true);
        return toResult(j, true);
      }
      const known = jobs.get(jobId);
      if (known) {
        line(known, size, true);
        return toResult(known, true);
      }
      const p = run(jobId, printer, Uint8Array.from(Buffer.from(req.bytesBase64, 'base64')));
      jobs.track(jobId, p);
      const j = await p;
      line(j, size, false);
      return toResult(j, false);
    },

    async printerStatus(req) {
      const st = await status(req.printer, statusOpts);
      return st.ok ? { ok: true } : { ok: false, fault: st.fault };
    },
  };
}
