/** ESC/POS command bytes (PC437 codepage). */
export const INIT = [0x1b, 0x40] as const;
export const CODEPAGE_PC437 = [0x1b, 0x74, 0x00] as const;
export const CUT_PARTIAL = [0x1d, 0x56, 0x42, 0x00] as const;
export const DRAWER_PIN2 = [0x1b, 0x70, 0x00, 0x19, 0xfa] as const;

export type Align = 'left' | 'center' | 'right';
export type Size = 'normal' | 'double-height' | 'double';

const ALIGN_N: Record<Align, number> = { left: 0, center: 1, right: 2 };
const SIZE_N: Record<Size, number> = { normal: 0x00, 'double-height': 0x01, double: 0x11 };

export const alignCmd = (a: Align): number[] => [0x1b, 0x61, ALIGN_N[a]];
export const boldCmd = (on: boolean): number[] => [0x1b, 0x45, on ? 1 : 0];
export const sizeCmd = (s: Size): number[] => [0x1d, 0x21, SIZE_N[s]];
export const feedCmd = (n: number): number[] => [
  0x1b,
  0x64,
  Math.min(255, Math.max(0, Math.trunc(n))),
];
export const LF = 0x0a;
