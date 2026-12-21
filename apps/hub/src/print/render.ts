import { renderBytes } from '@pos-base/core';
import type { PrintDoc } from '@pos-base/core';

/**
 * ESC/POS bytes for a job. Identical to what the print helper sends for the same doc: the
 * drawer kick is appended to the doc, never spliced in as raw bytes. The till already builds
 * its doc with the drawer block (core `printDocFor({ kickDrawer: true })`) and also sends
 * `kickDrawer: true`; the kick is added only when the doc has none, so the drawer pulses once.
 */
export const renderJob = (doc: PrintDoc, kickDrawer: boolean, width: 42 | 48): Uint8Array =>
  renderBytes(
    kickDrawer && !doc.some((b) => b.kind === 'drawer') ? [...doc, { kind: 'drawer' }] : doc,
    { width },
  );
