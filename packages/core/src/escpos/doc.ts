import {
  CODEPAGE_PC437,
  CUT_PARTIAL,
  DRAWER_PIN2,
  INIT,
  LF,
  alignCmd,
  boldCmd,
  feedCmd,
  sizeCmd,
  type Align,
  type Size,
} from './commands.js';
import { center, mapToCodepage, padRow, rightAlign, wrapText } from './layout.js';

export type PrintBlock =
  | {
      kind: 'text';
      text: string;
      align?: 'left' | 'center' | 'right';
      bold?: boolean;
      size?: 'normal' | 'double-height' | 'double';
    }
  | { kind: 'row'; left: string; right: string; bold?: boolean }
  | { kind: 'rule'; char?: '-' | '=' }
  | { kind: 'feed'; lines: number }
  | { kind: 'cut' }
  | { kind: 'drawer' };
export type PrintDoc = PrintBlock[];

type Opts = { width: 42 | 48 };

/** A block reduced to printable lines, with the style needed to print them. */
type Laid = {
  /** lines as displayed (renderText) */
  shown: string[];
  /** lines as sent (unpadded for aligned text; the printer aligns) */
  sent: string[];
  align: Align;
  bold: boolean;
  size: Size;
};

const lay = (b: PrintBlock, width: number): Laid | null => {
  switch (b.kind) {
    case 'text': {
      const align = b.align ?? 'left';
      const size = b.size ?? 'normal';
      const eff = size === 'double' ? Math.floor(width / 2) : width;
      const sent = wrapText(mapToCodepage(b.text), eff);
      const shown = sent.map((l) =>
        align === 'center' ? center(l, eff) : align === 'right' ? rightAlign(l, eff) : l,
      );
      return { shown, sent, align, bold: b.bold ?? false, size };
    }
    case 'row': {
      const lines = padRow(mapToCodepage(b.left), mapToCodepage(b.right), width);
      return { shown: lines, sent: lines, align: 'left', bold: b.bold ?? false, size: 'normal' };
    }
    case 'rule': {
      const l = (b.char ?? '-').repeat(width);
      return { shown: [l], sent: [l], align: 'left', bold: false, size: 'normal' };
    }
    case 'feed': {
      const n = Math.min(255, Math.max(0, Math.trunc(b.lines)));
      const blanks = Array.from({ length: n }, () => '');
      return { shown: blanks, sent: [], align: 'left', bold: false, size: 'normal' };
    }
    default:
      return null;
  }
};

const encode = (s: string): number[] =>
  Array.from(s, (ch) => (ch === 'ñ' ? 0xa4 : ch === 'Ñ' ? 0xa5 : ch.charCodeAt(0)));

export const renderBytes = (doc: PrintDoc, opts: Opts): Uint8Array => {
  const out: number[] = [...INIT, ...CODEPAGE_PC437];
  for (const b of doc) {
    if (b.kind === 'cut') out.push(...CUT_PARTIAL);
    else if (b.kind === 'drawer') out.push(...DRAWER_PIN2);
    else if (b.kind === 'feed') out.push(...feedCmd(b.lines));
    else {
      const l = lay(b, opts.width);
      if (!l) continue;
      if (l.align !== 'left') out.push(...alignCmd(l.align));
      if (l.bold) out.push(...boldCmd(true));
      if (l.size !== 'normal') out.push(...sizeCmd(l.size));
      for (const line of l.sent) out.push(...encode(line), LF);
      if (l.align !== 'left') out.push(...alignCmd('left'));
      if (l.bold) out.push(...boldCmd(false));
      if (l.size !== 'normal') out.push(...sizeCmd('normal'));
    }
  }
  return Uint8Array.from(out);
};

export const renderText = (doc: PrintDoc, opts: Opts): string[] =>
  doc.flatMap((b) => lay(b, opts.width)?.shown ?? []);

export const drawerKickBytes = (): Uint8Array => Uint8Array.from(DRAWER_PIN2);
