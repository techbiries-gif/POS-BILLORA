import { parsePesos, ZERO, type Centavos } from '../core';

/** Apply a Keypad key to a peso string being typed ("1250.5"). Max 2 decimals, no leading zeros. */
export function applyPesoKey(buf: string, key: string): string {
  if (key === 'C') return '';
  if (key === '⌫') return buf.slice(0, -1);
  if (key === '.') return buf.includes('.') ? buf : `${buf === '' ? '0' : buf}.`;
  if (key === '0' || key === '00' || /^[1-9]$/.test(key)) {
    const next = buf === '0' && !buf.includes('.') ? key.replace(/^0+/, '') : buf + key;
    const dot = next.indexOf('.');
    if (dot >= 0 && next.length - dot - 1 > 2) return buf;
    if (next.replace('.', '').length > 9) return buf;
    return next;
  }
  return buf;
}

/** Parse the typed buffer with core; an empty or half-typed buffer is zero. */
export function pesoValue(buf: string): Centavos {
  if (buf === '' || buf === '.') return ZERO;
  try {
    return parsePesos(buf.endsWith('.') ? buf.slice(0, -1) : buf);
  } catch {
    return ZERO;
  }
}
