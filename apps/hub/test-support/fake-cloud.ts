import * as fs from 'node:fs';
import * as path from 'node:path';
import { GENESIS_HASH, hashEvent, type JournalEvent, type StoreMasterData } from '@pos-base/core';
import {
  classifyCloudError,
  CloudRejectedError,
  CloudUnavailableError,
  type CloudClient,
  type ReleaseInfo,
  type TillReport,
} from '../src/cloud/client.js';
import type { HubCredentials, PushResult } from '@pos-base/cloud-contract';

export type CloudMethod =
  | 'claim'
  | 'pullMaster'
  | 'pushEvents'
  | 'fetchEvents'
  | 'tillCursors'
  | 'reportTills'
  | 'uploadSnapshot'
  | 'setLanIp'
  | 'setAcmeTxt'
  | 'clearAcmeTxt'
  | 'latestRelease'
  | 'downloadRelease';

/** The only rejection reasons hub_push_events returns. */
export type RejectReason = NonNullable<PushResult['reason']>;

interface Stored {
  cloudSeq: number;
  event: JournalEvent;
}

export class FakeCloud implements CloudClient {
  readonly calls: Record<CloudMethod, number> = {
    claim: 0,
    pullMaster: 0,
    pushEvents: 0,
    fetchEvents: 0,
    tillCursors: 0,
    reportTills: 0,
    uploadSnapshot: 0,
    setLanIp: 0,
    setAcmeTxt: 0,
    clearAcmeTxt: 0,
    latestRelease: 0,
    downloadRelease: 0,
  };
  /** Every successful reportTills call, in order. */
  readonly tillReports: TillReport[][] = [];
  readonly lanIps: string[] = [];
  readonly acmeTxt: Array<{ op: 'set' | 'clear'; value: string }> = [];
  readonly uploads: Array<{ name: string; size: number; bytes: Buffer }> = [];

  private online = true;
  private failures = 0;
  private revoked: false | 401 | 403 = false;
  private stored = new Map<string, Stored>();
  private nextSeq = 1;
  private rejections = new Map<string, RejectReason>();
  private onceRejections = new Map<string, RejectReason>();
  private master: StoreMasterData | undefined;
  private claims = new Map<string, HubCredentials>();
  private releases = new Map<string, { info: ReleaseInfo; bytes: Buffer }>();

  setOnline(v: boolean): void {
    this.online = v;
  }
  failNext(n: number): void {
    this.failures = n;
  }
  /**
   * Revoked or replaced hub. Like the real cloud, answers every authenticated call with
   * 403 `not_a_hub` (Postgres 42501); pass 401 to simulate an expired/deleted credential instead.
   */
  revoke(as: 401 | 403 = 403): void {
    this.revoked = as;
  }
  rejectEvent(eventId: string, reason: RejectReason): void {
    this.rejections.set(eventId, reason);
  }
  /** Reject the event on its next push only; later pushes accept it normally. */
  rejectEventOnce(eventId: string, reason: RejectReason): void {
    this.onceRejections.set(eventId, reason);
  }
  setMaster(m: StoreMasterData): void {
    this.master = m;
  }
  setClaim(code: string, creds: HubCredentials): void {
    this.claims.set(code, creds);
  }
  setRelease(channel: string, info: ReleaseInfo, bytes: Buffer | Uint8Array): void {
    this.releases.set(channel, { info, bytes: Buffer.from(bytes) });
  }
  /** Test-only: store events as-is, bypassing every check (for tampered / broken cloud data). */
  seedEvents(events: JournalEvent[]): void {
    for (const e of events) {
      this.stored.set(e.eventId, { cloudSeq: this.nextSeq++, event: structuredClone(e) });
    }
  }
  /** Stored events in cloud-seq order. */
  events(): JournalEvent[] {
    return [...this.stored.values()].sort((a, b) => a.cloudSeq - b.cloudSeq).map((s) => s.event);
  }

  private enter(method: CloudMethod, authenticated = true): void {
    this.calls[method]++;
    if (!this.online) throw new CloudUnavailableError('fake cloud offline');
    if (this.failures > 0) {
      this.failures--;
      throw new CloudUnavailableError('fake cloud injected failure');
    }
    if (authenticated && this.revoked) {
      throw classifyCloudError(
        this.revoked === 403
          ? { status: 403, code: '42501', message: 'not_a_hub' }
          : { status: 401, message: 'JWT expired' },
      );
    }
  }

  async claim(claimCode: string): Promise<HubCredentials> {
    this.enter('claim', false);
    const c = this.claims.get(claimCode);
    if (!c) throw new CloudRejectedError('invalid or expired claim code', 400);
    this.claims.delete(claimCode);
    return c;
  }

  async pullMaster(known: number): Promise<StoreMasterData | { unchanged: true; version: number }> {
    this.enter('pullMaster');
    if (!this.master) throw new CloudRejectedError('no master data', 404);
    if (this.master.version === known) return { unchanged: true, version: known };
    return structuredClone(this.master);
  }

  async pushEvents(events: JournalEvent[]): Promise<PushResult[]> {
    this.enter('pushEvents');
    if (events.length > 500) throw new CloudRejectedError('max 500 events per push', 400);
    return events.map((e): PushResult => {
      const once = this.onceRejections.get(e.eventId);
      if (once !== undefined) {
        this.onceRejections.delete(e.eventId);
        return { eventId: e.eventId, status: 'rejected', reason: once };
      }
      const reason = this.rejections.get(e.eventId);
      if (reason !== undefined) return { eventId: e.eventId, status: 'rejected', reason };
      const prior = this.stored.get(e.eventId);
      if (prior) {
        return prior.event.hash === e.hash
          ? { eventId: e.eventId, status: 'duplicate' }
          : { eventId: e.eventId, status: 'conflict' };
      }
      // Like the real cloud (hub_push_events): the chain link, then the hash recomputed from the event.
      if (!this.chainLinks(e))
        return { eventId: e.eventId, status: 'rejected', reason: 'chain_break' };
      if (hashEvent(e) !== e.hash) {
        return { eventId: e.eventId, status: 'rejected', reason: 'hash_mismatch' };
      }
      this.stored.set(e.eventId, { cloudSeq: this.nextSeq++, event: structuredClone(e) });
      return { eventId: e.eventId, status: 'accepted' };
    });
  }

  /** seq 1 starts at genesis; otherwise prevHash must be the stored seq-1 hash and the stored seq+1 must point back here. */
  private chainLinks(e: JournalEvent): boolean {
    if ((e.seq === 1) !== (e.prevHash === GENESIS_HASH)) return false;
    for (const { event: o } of this.stored.values()) {
      if (o.tillId !== e.tillId) continue;
      if (o.seq === e.seq - 1 && o.hash !== e.prevHash) return false;
      if (o.seq === e.seq + 1 && o.prevHash !== e.hash) return false;
    }
    return true;
  }

  async fetchEvents(
    afterCloudSeq: number,
    limit: number,
  ): Promise<{ events: JournalEvent[]; next: number | null }> {
    this.enter('fetchEvents');
    const rows = [...this.stored.values()]
      .filter((s) => s.cloudSeq > afterCloudSeq)
      .sort((a, b) => a.cloudSeq - b.cloudSeq);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      events: page.map((s) => structuredClone(s.event)),
      next: last && rows.length > page.length ? last.cloudSeq : null,
    };
  }

  async tillCursors(): Promise<Array<{ tillId: string; contiguousSeq: number }>> {
    this.enter('tillCursors');
    const byTill = new Map<string, Set<number>>();
    for (const { event } of this.stored.values()) {
      const set = byTill.get(event.tillId) ?? new Set<number>();
      set.add(event.seq);
      byTill.set(event.tillId, set);
    }
    return [...byTill.entries()].map(([tillId, seqs]) => {
      let n = 0;
      while (seqs.has(n + 1)) n++;
      return { tillId, contiguousSeq: n };
    });
  }

  async reportTills(reports: TillReport[]): Promise<void> {
    this.enter('reportTills');
    this.tillReports.push(structuredClone(reports));
  }

  async uploadSnapshot(name: string, file: string): Promise<void> {
    this.enter('uploadSnapshot');
    const bytes = fs.readFileSync(file);
    this.uploads.push({ name, size: bytes.length, bytes });
  }

  async setLanIp(ip: string): Promise<void> {
    this.enter('setLanIp');
    this.lanIps.push(ip);
  }
  async setAcmeTxt(value: string): Promise<void> {
    this.enter('setAcmeTxt');
    this.acmeTxt.push({ op: 'set', value });
  }
  async clearAcmeTxt(value: string): Promise<void> {
    this.enter('clearAcmeTxt');
    this.acmeTxt.push({ op: 'clear', value });
  }

  async latestRelease(channel: string): Promise<ReleaseInfo | null> {
    this.enter('latestRelease');
    return this.releases.get(channel)?.info ?? null;
  }

  async downloadRelease(p: string, toFile: string): Promise<void> {
    this.enter('downloadRelease');
    const hit = [...this.releases.values()].find((r) => r.info.path === p);
    if (!hit) throw new CloudRejectedError(`no such release ${p}`, 404);
    fs.mkdirSync(path.dirname(toFile), { recursive: true });
    fs.writeFileSync(toFile, hit.bytes);
  }
}
