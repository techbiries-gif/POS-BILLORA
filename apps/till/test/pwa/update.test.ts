import { shouldApplyUpdate } from '../../src/pwa/policy';

describe('shouldApplyUpdate', () => {
  it('applies only when the cart is empty and no dialog is open', () => {
    expect(shouldApplyUpdate({ cartEmpty: true, dialogOpen: false })).toBe(true);
    expect(shouldApplyUpdate({ cartEmpty: false, dialogOpen: false })).toBe(false);
    expect(shouldApplyUpdate({ cartEmpty: true, dialogOpen: true })).toBe(false);
    expect(shouldApplyUpdate({ cartEmpty: false, dialogOpen: true })).toBe(false);
  });
});
