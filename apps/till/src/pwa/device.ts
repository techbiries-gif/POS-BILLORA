/**
 * Which devices may be a till (decision round 4): Chrome / Edge / Chromium on Windows and Linux PCs, and
 * Chrome on Android tablets. iPhone / iPad (any browser, incl. iPadOS "desktop site" mode), Safari, Firefox
 * and macOS are refused. ChromeOS ("CrOS") is not on the decided list, so it is refused too.
 *
 * Round 7 decision: Macs and Chromebooks are not tills in release 1 (they can still use the back office).
 * Widen here if that changes; macOS also needs a macOS print helper.
 *
 * `HeadlessChrome` (Playwright / automation only — real users never have it) is accepted so the e2e suite
 * can run on a developer's Mac. It cannot be switched on by a query string or storage value.
 */
export function isSupportedTill(ua: string, maxTouchPoints = 0): boolean {
  if (/HeadlessChrome\//.test(ua)) return true;
  if (/iPhone|iPad|iPod/.test(ua)) return false;
  // iPadOS 13+ "desktop site" mode reports a Macintosh UA but has a touch screen.
  if (/Macintosh/.test(ua) && maxTouchPoints > 1) return false;
  if (/Macintosh|CrOS/.test(ua)) return false;
  if (/Firefox\/|FxiOS\//.test(ua)) return false;
  const chromium = /Chrome\/|Chromium\/|Edg\//.test(ua);
  if (!chromium) return false; // Safari and anything else
  return /Windows NT|Linux|Android/.test(ua);
}
