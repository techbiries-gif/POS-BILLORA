/** Pure text layout helpers. One printed column = one character (PC437). */

/** Map text to what PC437 can print: ₱→P, dashes→-, ñ/Ñ kept, other non-ASCII→?. Newlines kept. */
export const mapToCodepage = (s: string): string => {
  let out = '';
  for (const ch of s) {
    if (ch === '₱') out += 'P';
    else if (ch === '—' || ch === '–') out += '-';
    else if (ch === 'ñ' || ch === 'Ñ' || ch === '\n') out += ch;
    else {
      const c = ch.codePointAt(0) ?? 0;
      out += c >= 0x20 && c <= 0x7e ? ch : '?';
    }
  }
  return out;
};

/** Wrap on spaces to `width` columns; words longer than width are hard-split. Honors '\n'. */
export const wrapText = (text: string, width: number): string[] => {
  const w = Math.max(1, Math.trunc(width));
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let cur = '';
    for (const word of para.split(' ').filter((x) => x.length > 0)) {
      let rest = word;
      while (rest.length > w) {
        if (cur) {
          lines.push(cur);
          cur = '';
        }
        lines.push(rest.slice(0, w));
        rest = rest.slice(w);
      }
      if (!cur) cur = rest;
      else if (cur.length + 1 + rest.length <= w) cur += ' ' + rest;
      else {
        lines.push(cur);
        cur = rest;
      }
    }
    lines.push(cur);
  }
  return lines;
};

/** Centre: left pad floor((width-len)/2), no trailing padding. */
export const center = (text: string, width: number): string =>
  ' '.repeat(Math.max(0, Math.floor((width - text.length) / 2))) + text;

export const rightAlign = (text: string, width: number): string =>
  ' '.repeat(Math.max(0, width - text.length)) + text;

/** Row: left + spaces + right filling exactly `width`; wraps left text above if needed. */
export const padRow = (left: string, right: string, width: number): string[] => {
  const r = right.slice(0, width);
  const lines = wrapText(left, Math.max(1, width - r.length - (r ? 1 : 0)));
  const last = lines.pop() ?? '';
  const gap = width - last.length - r.length;
  if (gap >= (last ? 1 : 0)) return [...lines, last + ' '.repeat(gap) + r];
  return [...lines, last, rightAlign(r, width)];
};
