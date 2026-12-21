/** Which full-screen block (if any) replaces the till shell. Order matters: retired beats re-pair. */
export type ShellBlock = 'blocking' | 'retired' | 'repair' | null;

export function shellBlock(s: {
  blocking: boolean;
  sealed: boolean;
  needsRepair: boolean;
  phase: string;
}): ShellBlock {
  if (s.blocking) return 'blocking';
  // A sealed (retired) till shows only its final block; the hub refuses it as revoked, which must not
  // read as "needs to be paired again".
  if (s.sealed) return 'retired';
  if (s.needsRepair && s.phase !== 'booting' && s.phase !== 'pairing') return 'repair';
  return null;
}
