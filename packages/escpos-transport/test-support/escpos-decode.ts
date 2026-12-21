/** Minimal ESC/POS decoder for tests and the printer-sim CLI. */
export interface DecodedOp {
  op: 'init' | 'text' | 'cut' | 'drawer' | 'status_query' | 'other';
  value?: string;
  pin?: 0 | 1;
}

const ESC = 0x1b;
const GS = 0x1d;
const DLE = 0x10;
const LF = 0x0a;

function charFor(b: number): string {
  if (b === 0xa4) return 'ñ';
  if (b === 0xa5) return 'Ñ';
  return String.fromCharCode(b);
}

export function decodeEscPos(bytes: Uint8Array): DecodedOp[] {
  const ops: DecodedOp[] = [];
  let text = '';
  const flush = (): void => {
    if (text.length > 0) {
      ops.push({ op: 'text', value: text });
      text = '';
    }
  };
  const at = (i: number): number => bytes[i] ?? 0;
  let i = 0;
  while (i < bytes.length) {
    const b = at(i);
    if (b === LF) {
      ops.push({ op: 'text', value: text });
      text = '';
      i += 1;
    } else if (b === ESC) {
      flush();
      const c = at(i + 1);
      if (c === 0x40) {
        ops.push({ op: 'init' });
        i += 2;
      } else if (c === 0x70) {
        ops.push({ op: 'drawer', pin: at(i + 2) === 1 ? 1 : 0 });
        i += 5;
      } else {
        // codepage (t), align (a), bold (E), feed (d) and unknown ESC commands: 3 bytes
        ops.push({ op: 'other' });
        i += 3;
      }
    } else if (b === GS) {
      flush();
      const c = at(i + 1);
      if (c === 0x56) {
        ops.push({ op: 'cut' });
        const m = at(i + 2);
        i += m === 0x41 || m === 0x42 ? 4 : 3;
      } else {
        // size (GS ! n) and unknown GS commands: 3 bytes
        ops.push({ op: 'other' });
        i += 3;
      }
    } else if (b === DLE && at(i + 1) === 0x04) {
      flush();
      ops.push({ op: 'status_query', value: String(at(i + 2)) });
      i += 3;
    } else if (b >= 0x20) {
      text += charFor(b);
      i += 1;
    } else {
      flush();
      ops.push({ op: 'other' });
      i += 1;
    }
  }
  flush();
  return ops;
}
