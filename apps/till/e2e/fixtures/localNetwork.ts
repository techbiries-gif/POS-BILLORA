import type { Browser, Page } from '@playwright/test';

/**
 * Put Chromium's `local-network-access` permission for `origin` into the `denied` state (the state a user
 * gets after clicking "Block"). Playwright's `grantPermissions` can only grant; there is no API to deny, and
 * without any decision the permission stays `prompt` (fetches fail, but `navigator.permissions` reports
 * `prompt`, which the till does not treat as `blocked`). So this talks to the browser over CDP
 * (`Browser.setPermission`), scoped to the browser context that owns `page`.
 * The override lives as long as the CDP session opened here (it is left open until the browser closes).
 */
export async function denyLocalNetworkAccess(
  browser: Browser,
  page: Page,
  origin: string,
): Promise<void> {
  const cdp = await browser.newBrowserCDPSession();
  // Not detached on purpose: Chromium drops a CDP permission override when its session goes away. The
  // session ends with the browser context/test.
  {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'page' && t.url === page.url());
    if (target?.browserContextId === undefined) {
      throw new Error(`no page target for ${page.url()} to deny local network access on`);
    }
    await cdp.send('Browser.setPermission', {
      permission: { name: 'local-network-access' },
      setting: 'denied',
      origin,
      browserContextId: target.browserContextId,
    });
  }
}
