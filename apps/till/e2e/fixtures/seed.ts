import { test as base, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { sampleStoreMaster } from '@pos-base/core/testing';
import type { StoreMasterData } from '@pos-base/core';
import { startFakeHub, type FakeHub, type FakeHubOptions } from './fakeHub';

export function seedStore(): StoreMasterData {
  return sampleStoreMaster();
}

interface Fixtures {
  /** Options for the fake hub (override with test.use({ hubOptions })). */
  hubOptions: Partial<Omit<FakeHubOptions, 'seed'>>;
  /** A started fake hub serving the built till + /v1 API on one origin; closed after the test. */
  hub: FakeHub;
  /** Navigate the page to the till served by the fake hub. */
  gotoTill: (path?: string) => Promise<void>;
}

export const test = base.extend<Fixtures>({
  hubOptions: [{}, { option: true }],
  hub: async ({ hubOptions }, provide) => {
    const hub = await startFakeHub({ seed: seedStore(), ...hubOptions });
    await provide(hub);
    await hub.close();
  },
  gotoTill: async ({ page, hub }, provide) => {
    const go = async (path = '/'): Promise<void> => {
      await openTill(page, hub, path);
    };
    await provide(go);
  },
});

export async function openTill(page: Page, hub: FakeHub, path = '/'): Promise<void> {
  await page.goto(`${hub.origin}${path}`);
}

export { expect };
