import { type MasterDataSnapshot } from '../catalog/types.js';
import { formatPesos, type BasisPoints, type Centavos } from '../money/centavos.js';
import { type PrintBlock } from '../escpos/doc.js';
import { formatManila } from '../time/manila.js';

export const money = (c: Centavos): string => formatPesos(c);

/** 1200 -> "12", 250 -> "2.5", 2000 -> "20". Drops a trailing ".00" / ".0". */
export const pct = (b: BasisPoints): string => {
  const whole = Math.trunc(b / 100);
  const frac = String(Math.abs(b % 100))
    .padStart(2, '0')
    .replace(/0+$/, '');
  return frac === '' ? String(whole) : `${String(whole)}.${frac}`;
};

/** '123456789' -> '123-456-789' (non-9-digit values are returned unchanged). */
export const formatTin = (tin: string): string =>
  /^\d{9}$/.test(tin) ? `${tin.slice(0, 3)}-${tin.slice(3, 6)}-${tin.slice(6)}` : tin;

/** '2026-12-07T04:34:56.000Z' -> '2026-12-07 12:34' (Manila time, whatever offset the input carries). */
export const formatIssued = (iso: string): string => formatManila(iso, 'minute');

export const text = (
  t: string,
  o: Omit<Extract<PrintBlock, { kind: 'text' }>, 'kind' | 'text'> = {},
): PrintBlock => ({ kind: 'text', text: t, ...o });

export const row = (left: string, right: string, bold = false): PrintBlock => ({
  kind: 'row',
  left,
  right,
  ...(bold ? { bold } : {}),
});

export const rule: PrintBlock = { kind: 'rule' };

/** Centred bold banner such as REPRINT or the training line. */
export const bannerBlock = (
  t: string,
  size: 'normal' | 'double-height' | 'double' = 'normal',
): PrintBlock => text(t, { align: 'center', bold: true, size });

/** Registered name, trade name, address, VAT REG TIN, MIN, S/N, PTU No. */
export const businessHeader = (master: MasterDataSnapshot): PrintBlock[] => {
  const b = master.business;
  return [
    text(b.registeredName, { align: 'center', bold: true }),
    ...(b.tradeName !== null && b.tradeName !== '' ? [text(b.tradeName, { align: 'center' })] : []),
    text(master.store.address, { align: 'center' }),
    text(`VAT REG TIN ${formatTin(b.tin)}-${master.store.branchCode}`, { align: 'center' }),
    text(`MIN ${master.till.min}`, { align: 'center' }),
    text(`S/N ${master.till.machineSerialNo}`, { align: 'center' }),
    text(`PTU No. ${master.till.ptuNo}`, { align: 'center' }),
  ];
};

/** POS supplier block: name, address, TIN, accreditation, issued, valid until. */
export const supplierFooter = (master: MasterDataSnapshot): PrintBlock[] => {
  const s = master.supplier;
  return [
    text(s.name),
    text(s.address),
    text(`TIN ${formatTin(s.tin)}`),
    text(`Accred. No. ${s.accreditationNo}`),
    text(`Issued ${s.accreditationIssuedOn}`),
    text(`Valid until ${s.accreditationValidUntil ?? 'N/A'}`),
  ];
};

export const receiptFooter = (master: MasterDataSnapshot): PrintBlock[] =>
  master.store.receiptFooterLines.map((l) => text(l, { align: 'center' }));

export const REPRINT_BANNER = '*** REPRINT ***';
export const TRAINING_BANNER = 'TRAINING — NOT A SALES INVOICE';
