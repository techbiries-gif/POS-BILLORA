/** A waiting service worker may take over only between sales: empty bill, nothing modal on screen. */
export function shouldApplyUpdate(s: { cartEmpty: boolean; dialogOpen: boolean }): boolean {
  return s.cartEmpty && !s.dialogOpen;
}
