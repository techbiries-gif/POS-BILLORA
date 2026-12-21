import { type MasterDataSnapshot } from '../catalog/types.js';
import { type PrintDoc } from '../escpos/doc.js';
import { type JournalEvent, type NoSaleReason } from '../journal/events.js';
import {
  REPRINT_BANNER,
  TRAINING_BANNER,
  bannerBlock,
  businessHeader,
  formatIssued,
  rule,
  text,
} from './common.js';

type NoSaleEvent = Extract<JournalEvent, { type: 'drawer.opened' }>;

export const NO_SALE_NOT_OR = 'THIS IS NOT AN OFFICIAL RECEIPT';

export const NO_SALE_REASON_LABEL: Record<NoSaleReason, string> = {
  change: 'Change',
  count: 'Count',
  other: 'Other',
};

const reasonLine = (p: NoSaleEvent['payload']): string => {
  const label = p.noSaleReason === undefined ? '' : NO_SALE_REASON_LABEL[p.noSaleReason];
  return p.note === undefined || p.note === '' ? label : `${label} - ${p.note}`;
};

/**
 * The non-fiscal "NO SALE" slip that carries the drawer kick. It has no invoice or slip number (it is not a
 * sale and not in any numbered series); BIR checklist item 11 requires "THIS IS NOT AN OFFICIAL RECEIPT".
 * The time printed is `payload.slipAt` (fixed before the print), falling back to `occurredAt`.
 */
export const noSaleSlipDoc = (
  e: NoSaleEvent,
  master: MasterDataSnapshot,
  opts: { reprint: boolean },
): PrintDoc => {
  const p = e.payload;
  const supervisor =
    p.supervisorId === undefined
      ? '-'
      : (master.users.find((u) => u.id === p.supervisorId)?.name ?? p.supervisorId);
  const cashier = master.users.find((u) => u.id === e.actorId)?.name ?? e.actorId;
  const d: PrintDoc = [];
  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push(...businessHeader(master));
  if (e.training) d.push(bannerBlock(TRAINING_BANNER, 'double-height'));
  d.push(
    text('NO SALE', { align: 'center', bold: true, size: 'double' }),
    text(`Till ${master.till.name} (MIN ${master.till.min})`),
    text(formatIssued(p.slipAt ?? e.occurredAt)),
    text(`Cashier: ${cashier}`),
    text(`Supervisor: ${supervisor}`),
    text(`Reason: ${reasonLine(p)}`),
    rule,
    text(NO_SALE_NOT_OR, { align: 'center', bold: true }),
  );
  if (opts.reprint) d.push(bannerBlock(REPRINT_BANNER));
  d.push({ kind: 'feed', lines: 3 }, { kind: 'cut' });
  return d;
};

/** Electronic-journal lines for a no-sale open (no master data there, so ids stand in for names). */
export const noSaleSlipText = (e: NoSaleEvent): string[] => [
  `  NO SALE ${reasonLine(e.payload)}`,
  `  CASHIER ${e.actorId} SUPERVISOR ${e.payload.supervisorId ?? '-'}`,
  `  ${NO_SALE_NOT_OR}`,
];
