import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KNOWN_PIN_HASH } from '@pos-base/core/testing';
import { hashPin, verifyPin } from './pin.ts';

const read = (rel: string): Buffer => readFileSync(new URL(rel, import.meta.url));

describe('_shared/pin.ts', () => {
  it('is byte-identical to packages/core/src/auth/pin.ts (run `pnpm sync-pin`)', () => {
    expect(read('./pin.ts').equals(read('../../../packages/core/src/auth/pin.ts'))).toBe(true);
  });

  it('hashPin(2580, 00..0f) equals core KNOWN_PIN_HASH', async () => {
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
    expect(await hashPin('2580', salt)).toBe(KNOWN_PIN_HASH);
    expect(await verifyPin('2580', KNOWN_PIN_HASH)).toBe(true);
    expect(await verifyPin('2581', KNOWN_PIN_HASH)).toBe(false);
  });
});
