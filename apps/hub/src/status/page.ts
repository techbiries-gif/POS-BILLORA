import type { StatusResponse } from '../../contract/index.js';
import { formatManila } from '@pos-base/core';
import { SKEW_WARNING_SECONDS } from './status.js';

export interface HelperDownload {
  platform: string;
  version: string;
  url: string;
}

export interface PageOptions {
  now: Date;
  helperDownloads?: () => HelperDownload[];
}

const CERT_WARN_DAYS = 14;
const DAY_MS = 86_400_000;

const esc = (v: unknown): string =>
  String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Only same-origin download paths (or https URLs) become links. */
const safeHref = (url: string): string | undefined =>
  url.startsWith('/downloads/') || /^https:\/\//i.test(url) ? url : undefined;

const CSS = `
body{font:16px/1.45 system-ui,sans-serif;margin:0;padding:16px;background:#f6f6f4;color:#1b1b1b;max-width:900px}
h1{margin:0 0 12px}h2{margin:24px 0 8px;font-size:1.1rem}
.banner{background:#b00020;color:#fff;font-size:1.4rem;font-weight:700;padding:16px;margin:12px 0;border-radius:6px}
.warn{color:#b00020;font-weight:700}.ok{color:#1b6e2e;font-weight:700}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}
.card{background:#fff;border:1px solid #ccc;border-radius:6px;padding:12px}
a{color:#0b4fd0}`;

/** Store time: every instant on the page is shown as Asia/Manila (UTC+08:00), unparseable text as-is. */
const manila = (iso: string): string => {
  try {
    return esc(formatManila(iso, 'minute'));
  } catch {
    return esc(iso);
  }
};
const when = (iso: string | null): string => (iso === null ? 'never' : manila(iso));

const certLine = (s: StatusResponse, now: Date): string => {
  if (s.certNotAfter === null) {
    return '<span class="warn">No certificate: the till app cannot run until one is issued.</span>';
  }
  const days = Math.floor((Date.parse(s.certNotAfter) - now.getTime()) / DAY_MS);
  const warn = days < CERT_WARN_DAYS;
  const text = `${manila(s.certNotAfter)} (${days < 0 ? 'EXPIRED' : `${days} days left`})`;
  return warn
    ? `<span class="warn">${text} - certificate expires soon</span>`
    : `<span class="ok">${text}</span>`;
};

const printerRows = (s: StatusResponse): string =>
  s.printers.length === 0
    ? '<tr><td colspan="3">No printers known yet.</td></tr>'
    : s.printers
        .map((p) => {
          const bad = p.state === 'needs_attention' || p.state === 'offline';
          return `<tr><td>${esc(p.id)}</td><td class="${bad ? 'warn' : ''}">${esc(p.state)}</td><td>${p.fault ? esc(p.fault) : ''}</td></tr>`;
        })
        .join('');

const tillRows = (s: StatusResponse): string =>
  s.tills.length === 0
    ? '<tr><td colspan="5">No tills known yet.</td></tr>'
    : s.tills
        .map((t) => {
          const skew =
            t.skewSeconds === null
              ? ''
              : t.skewWarning
                ? `<span class="warn">${esc(t.skewSeconds)} s - clock skew over ${SKEW_WARNING_SECONDS} s</span>`
                : `${esc(t.skewSeconds)} s`;
          const missing = t.cursor.missing.length;
          return `<tr><td>${esc(t.id)}${t.status === 'retiring' ? ' <small>(retiring)</small>' : ''}</td><td>${when(t.lastSeenAt)}</td><td>${esc(t.cursor.hubContiguousSeq)} / cloud ${esc(t.cursor.cloudAckedSeq)}${missing > 0 ? ` <span class="warn">(${missing} missing)</span>` : ''}</td><td class="${t.openGaps > 0 ? 'warn' : ''}">${esc(t.openGaps)}</td><td>${skew}</td></tr>`;
        })
        .join('');

const alertRows = (s: StatusResponse): string =>
  s.alerts.length === 0
    ? '<tr><td colspan="3">No open alerts.</td></tr>'
    : s.alerts
        .map(
          (a) =>
            `<tr><td class="warn">${esc(a.kind)}</td><td>${esc(a.detail)}</td><td>${manila(a.createdAt)}</td></tr>`,
        )
        .join('');

const downloads = (opts: PageOptions): string => {
  const list = opts.helperDownloads?.() ?? [];
  if (list.length === 0) {
    return '<p>Print helper downloads are listed after the first release is installed.</p>';
  }
  const items = list
    .map((d) => {
      const href = safeHref(d.url);
      const label = `${esc(d.platform)} ${esc(d.version)}`;
      return `<li>${href ? `<a href="${esc(href)}">${label}</a>` : label}</li>`;
    })
    .join('');
  return `<ul>${items}</ul>`;
};

/** Server-rendered, script-free status page. Every dynamic string is escaped. */
export const renderStatusPage = (s: StatusResponse, opts: PageOptions): string => {
  const address = s.hostname === '' ? '' : `https://${s.hostname}`;
  const banner = s.clockSynced
    ? ''
    : '<div class="banner" role="alert">CLOCK NOT SYNCHRONISED - receipts and journal times may be wrong. Check the hub internet and time service.</div>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hub status</title><style>${CSS}</style></head><body>
<h1>Hub status</h1>
${banner}
<div class="card">
<p><strong>Hub address (open this on the till):</strong> ${
    address
      ? `<a href="${esc(address)}">${esc(address)}</a>`
      : '<span class="warn">not claimed yet</span>'
  }</p>
<p><strong>Hub:</strong> ${esc(s.hubId || 'not claimed')} &middot; version ${esc(s.version)}</p>
<p><strong>Certificate expires:</strong> ${certLine(s, opts.now)}</p>
<p><strong>Clock:</strong> ${s.clockSynced ? '<span class="ok">synchronised</span>' : '<span class="warn">NOT synchronised</span>'}</p>
</div>
<h2>Cloud sync</h2>
<div class="card">
<p>Events waiting to upload: <strong>${esc(s.cloud.pendingEvents)}</strong></p>
<p>Last successful sync: ${when(s.cloud.lastOkAt)}</p>
<p>Last error: ${s.cloud.lastError === null ? 'none' : `<span class="warn">${esc(s.cloud.lastError)}</span>`}</p>
</div>
<h2>Alerts</h2>
<table><tr><th>Kind</th><th>Detail</th><th>Raised</th></tr>${alertRows(s)}</table>
<h2>Printers</h2>
<table><tr><th>Printer</th><th>State</th><th>Fault</th></tr>${printerRows(s)}</table>
<h2>Tills</h2>
<table><tr><th>Till</th><th>Last seen</th><th>Journal (hub / cloud)</th><th>Open gaps</th><th>Clock skew</th></tr>${tillRows(s)}</table>
<h2>Setting up a till</h2>
<p>Issue a pairing code for the till in the back office, open the hub address above on the till and enter the code.</p>
<h2>Print helper downloads</h2>
${downloads(opts)}
</body></html>`;
};
