/**
 * Serve the till at a production-shaped origin without binding port 443.
 *
 * The real print helper only accepts browser requests whose Origin is exactly
 * `https://h-<id>.hub.<hubDomain>` (https, no port). The e2e till normally runs on http://127.0.0.1:<port>,
 * which the helper (rightly) refuses. `routeProductionOrigin` installs a Playwright route on the browser
 * context: every request to the production-shaped origin is forwarded (method, headers, body) to the real
 * local server returned by `target()`, and the response is handed back to the page as-is. Requests to any
 * other origin (notably the helper at http://127.0.0.1:9123) are NOT routed, so they reach the real server
 * with the real `Origin: https://h-<id>.hub.<hubDomain>` header.
 *
 * When `target()` returns null, or the backend refuses/drops the connection (e.g. FakeHub.setOffline), the
 * request is aborted with `connectionrefused` - what a browser sees when a hub is down.
 *
 * Contexts that use this MUST be created with `serviceWorkers: 'block'`, otherwise the till's service worker
 * answers requests before routing sees them (use `test.use({ serviceWorkers: 'block' })`).
 */
import type { BrowserContext, Page } from '@playwright/test';

export const HUB_DOMAIN = 'pos.test';
export const HUB_HOST = `h-e2e1.hub.${HUB_DOMAIN}`;
export const HUB_ORIGIN = `https://${HUB_HOST}`;

export interface ProductionRoute {
  /** Stop forwarding (the route is removed). */
  dispose(): Promise<void>;
}

/**
 * @param target the real server (origin, no trailing slash) to forward to, or null while it is "down".
 * @param origin the production-shaped origin to serve (default HUB_ORIGIN).
 */
export async function routeProductionOrigin(
  context: BrowserContext,
  target: () => string | null,
  origin: string = HUB_ORIGIN,
): Promise<ProductionRoute> {
  const handler = async (route: import('@playwright/test').Route): Promise<void> => {
    const base = target();
    if (base === null) {
      await route.abort('connectionrefused');
      return;
    }
    const url = new URL(route.request().url());
    const rewritten = `${base}${url.pathname}${url.search}`;
    try {
      const response = await route.fetch({ url: rewritten, maxRedirects: 0 });
      await route.fulfill({ response });
    } catch {
      // backend down / socket destroyed: behave like a refused connection
      await route.abort('connectionrefused').catch(() => undefined);
    }
  };
  await context.route(`${origin}/**`, handler);
  return { dispose: () => context.unroute(`${origin}/**`, handler) };
}

/** Open the till at the production-shaped origin. */
export async function openTillAtProductionOrigin(
  page: Page,
  path = '/',
  origin: string = HUB_ORIGIN,
): Promise<void> {
  await page.goto(`${origin}${path}`);
}
