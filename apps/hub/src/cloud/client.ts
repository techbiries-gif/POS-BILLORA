import type { JournalEvent } from '@pos-base/core';
import type { HubCredentials, MasterDataResponse, PushResult } from '@pos-base/cloud-contract';

export type { HubCredentials, MasterDataResponse, PushResult } from '@pos-base/cloud-contract';

export interface ReleaseInfo {
  version: string;
  path: string;
  sha256: string;
  signature: string;
  /** Oldest helper app this release works with (hub_latest_release). */
  minHelperVersion?: string | null;
}

/** One till's sync position, sent to the cloud's `hub_report_tills` (max 200 per call). */
import type { TillReport } from '@pos-base/cloud-contract';
export type { TillReport } from '@pos-base/cloud-contract';

export interface CloudClient {
  claim(claimCode: string): Promise<HubCredentials>;
  pullMaster(knownVersion: number): Promise<MasterDataResponse>;
  pushEvents(events: JournalEvent[]): Promise<PushResult[]>;
  fetchEvents(
    afterCloudSeq: number,
    limit: number,
  ): Promise<{ events: JournalEvent[]; next: number | null }>;
  tillCursors(): Promise<Array<{ tillId: string; contiguousSeq: number }>>;
  reportTills(reports: TillReport[]): Promise<void>;
  uploadSnapshot(name: string, file: string): Promise<void>;
  setLanIp(ip: string): Promise<void>;
  setAcmeTxt(value: string): Promise<void>;
  clearAcmeTxt(value: string): Promise<void>;
  latestRelease(channel: string): Promise<ReleaseInfo | null>;
  downloadRelease(path: string, toFile: string): Promise<void>;
}

/** Network / 5xx / timeout: retryable. */
export class CloudUnavailableError extends Error {
  constructor(message = 'cloud unavailable') {
    super(message);
    this.name = 'CloudUnavailableError';
  }
}

/** 4xx: not retryable. */
export class CloudRejectedError extends Error {
  readonly status: number | undefined;
  constructor(message = 'cloud rejected request', status?: number) {
    super(message);
    this.name = 'CloudRejectedError';
    this.status = status;
  }
}

/** 401, 403 `not_a_hub` or invalid_grant: hub credential rotated, replaced or revoked. */
export class CloudAuthRevokedError extends Error {
  constructor(message = 'hub credential revoked or rotated') {
    super(message);
    this.name = 'CloudAuthRevokedError';
  }
}

export type CloudError = CloudUnavailableError | CloudRejectedError | CloudAuthRevokedError;

const NOT_A_HUB_RE = /not_a_hub/i;

const REVOKED_RE =
  /invalid_grant|invalid_refresh_token|refresh_token_not_found|refresh token|invalid login credentials|invalid_credentials|session_not_found|session_expired/i;

/**
 * Pure mapping from a thrown error / response-like object to a typed cloud error.
 * Accepts supabase-js errors (status, code, message, context.status) and plain Errors.
 */
export function classifyCloudError(err: unknown): CloudError {
  if (
    err instanceof CloudUnavailableError ||
    err instanceof CloudRejectedError ||
    err instanceof CloudAuthRevokedError
  ) {
    return err;
  }
  const o = (typeof err === 'object' && err !== null ? err : {}) as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    context?: { status?: unknown };
  };
  const message =
    typeof o.message === 'string' ? o.message : typeof err === 'string' ? err : 'cloud error';
  const rawStatus = typeof o.status === 'number' ? o.status : o.context?.status;
  const status = typeof rawStatus === 'number' ? rawStatus : undefined;
  const code = typeof o.code === 'string' ? o.code : '';

  // The cloud answers a revoked or replaced hub with 403 `not_a_hub` (Postgres 42501), not 401.
  // Any other 403 is an ordinary rejection.
  const notAHub = status === 403 && NOT_A_HUB_RE.test(`${code} ${message}`);
  if (status === 401 || notAHub || REVOKED_RE.test(code) || REVOKED_RE.test(message)) {
    return new CloudAuthRevokedError(message);
  }
  if (status === undefined || status === 0 || status >= 500 || status === 408 || status === 429) {
    return new CloudUnavailableError(message);
  }
  if (status >= 400) return new CloudRejectedError(message, status);
  return new CloudUnavailableError(message);
}
