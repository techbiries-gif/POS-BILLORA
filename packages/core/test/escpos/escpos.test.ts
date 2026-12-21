import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { drawerKickBytes, renderBytes, renderText, type PrintBlock } from '../../src/escpos/doc.js';
import { center, mapToCodepage, padRow, wrapText } from '../../src/escpos/layout.js';

const hex = (u: Uint8Array): string =>
  Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

describe('renderBytes', () => {
  it('pinned sequence for a centred line and cut', () => {
    const b = renderBytes([{ kind: 'text', text: 'HI', align: 'center' }, { kind: 'cut' }], {
      width: 48,
    });
    expect(hex(b)).toBe('1b40' + '1b7400' + '1b6101' + '4849' + '0a' + '1b6100' + '1d564200');
  });
  it('bold and double size set then reset', () => {
    const b = renderBytes([{ kind: 'text', text: 'A', bold: true, size: 'double' }], { width: 48 });
    expect(hex(b)).toBe('1b401b7400' + '1b4501' + '1d2111' + '410a' + '1b4500' + '1d2100');
  });
  it('double-height uses 01', () => {
    const b = renderBytes([{ kind: 'text', text: 'A', size: 'double-height' }], { width: 48 });
    expect(hex(b)).toBe('1b401b7400' + '1d2101' + '410a' + '1d2100');
  });
  it('plain left text emits no style commands', () => {
    expect(hex(renderBytes([{ kind: 'text', text: 'A' }], { width: 48 }))).toBe('1b401b7400410a');
  });
  it('row pads to 48 columns', () => {
    const b = renderBytes([{ kind: 'row', left: 'TOTAL', right: '100.00' }], { width: 48 });
    expect(b.length).toBe(5 + 48 + 1);
    expect(b[b.length - 1]).toBe(0x0a);
  });
  it('rule, feed, drawer, cut bytes', () => {
    const b = renderBytes(
      [
        { kind: 'rule', char: '=' },
        { kind: 'feed', lines: 3 },
        { kind: 'drawer' },
        { kind: 'cut' },
      ],
      { width: 42 },
    );
    expect(hex(b)).toBe(
      '1b401b7400' + '3d'.repeat(42) + '0a' + '1b6403' + '1b700019fa' + '1d564200',
    );
  });
  it('maps ñ/Ñ to PC437 and peso to P', () => {
    const b = renderBytes([{ kind: 'text', text: '₱ñÑ—é' }], { width: 48 });
    expect(hex(b)).toBe('1b401b7400' + '50a4a5' + '2d3f' + '0a');
  });
});

describe('renderText', () => {
  it('gives the centred string', () => {
    expect(renderText([{ kind: 'text', text: 'HI', align: 'center' }], { width: 48 })).toEqual([
      ' '.repeat(23) + 'HI',
    ]);
  });
  it('right align pads left', () => {
    expect(renderText([{ kind: 'text', text: 'HI', align: 'right' }], { width: 42 })).toEqual([
      ' '.repeat(40) + 'HI',
    ]);
  });
  it('training banner renders ASCII', () => {
    expect(
      renderText([{ kind: 'text', text: 'TRAINING — NOT A SALES INVOICE' }], { width: 48 }),
    ).toEqual(['TRAINING - NOT A SALES INVOICE']);
  });
  it('en dash and peso, ñ kept, others ?', () => {
    expect(renderText([{ kind: 'text', text: '₱5–6 ñÑ é 日' }], { width: 48 })).toEqual([
      'P5-6 ñÑ ? ?',
    ]);
  });
  it('row is exactly width', () => {
    expect(renderText([{ kind: 'row', left: 'TOTAL', right: '100.00' }], { width: 42 })).toEqual([
      'TOTAL' + ' '.repeat(31) + '100.00',
    ]);
  });
  it('long text wraps on spaces', () => {
    const t = 'aaaa bbbb cccc';
    expect(renderText([{ kind: 'text', text: t }], { width: 42 })).toEqual([t]);
    expect(wrapText(t, 9)).toEqual(['aaaa bbbb', 'cccc']);
  });
  it('double size halves the columns', () => {
    expect(
      renderText([{ kind: 'text', text: 'aaaa bbbb', size: 'double' }], { width: 8 as 42 }),
    ).toEqual(['aaaa', 'bbbb']);
  });
  it('rule, feed, cut, drawer', () => {
    expect(
      renderText(
        [{ kind: 'rule' }, { kind: 'feed', lines: 2 }, { kind: 'cut' }, { kind: 'drawer' }],
        {
          width: 42,
        },
      ),
    ).toEqual(['-'.repeat(42), '', '']);
  });
});

describe('drawerKickBytes', () => {
  it('is pin 2 pulse', () => {
    expect(hex(drawerKickBytes())).toBe('1b700019fa');
  });
});

describe('layout helpers', () => {
  it('wrapText hard-splits long words and keeps newlines', () => {
    expect(wrapText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText('xx abcdefghij', 4)).toEqual(['xx', 'abcd', 'efgh', 'ij']);
    expect(wrapText('a\nb', 10)).toEqual(['a', 'b']);
    expect(wrapText('', 10)).toEqual(['']);
  });
  it('center floors left pad, no trailing', () => {
    expect(center('abc', 8)).toBe('  abc');
    expect(center('toolongtext', 4)).toBe('toolongtext');
  });
  it('padRow wraps left and keeps right on last line', () => {
    expect(padRow('A', 'B', 6)).toEqual(['A    B']);
    expect(padRow('one two three', '9.00', 12)).toEqual(['one two', 'three   9.00']);
    expect(padRow('', 'X', 4)).toEqual(['   X']);
  });
  it('mapToCodepage', () => {
    expect(mapToCodepage('₱1 — 2 – 3 ñ Ñ ü')).toBe('P1 - 2 - 3 ñ Ñ ?');
  });
});

describe('properties', () => {
  const widths = fc.constantFrom<42 | 48>(42, 48);
  it('no rendered line exceeds width', () => {
    const block: fc.Arbitrary<PrintBlock> = fc.oneof(
      fc.record({
        kind: fc.constant('text' as const),
        text: fc.string({ maxLength: 200 }),
        align: fc.constantFrom('left' as const, 'center' as const, 'right' as const),
        size: fc.constantFrom('normal' as const, 'double-height' as const, 'double' as const),
      }),
      fc.record({
        kind: fc.constant('row' as const),
        left: fc.string({ maxLength: 120 }),
        right: fc.string({ maxLength: 60 }),
      }),
    );
    fc.assert(
      fc.property(fc.array(block, { maxLength: 6 }), widths, (doc, width) => {
        for (const l of renderText(doc, { width })) expect(l.length).toBeLessThanOrEqual(width);
      }),
    );
  });
  it('row lines that fit are exactly width', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 15 }), fc.string({ maxLength: 15 }), (l, r) => {
        const lines = renderText([{ kind: 'row', left: l, right: r }], { width: 42 });
        expect(lines).toHaveLength(1);
        expect(lines[0]?.length).toBe(42);
      }),
    );
  });
});
