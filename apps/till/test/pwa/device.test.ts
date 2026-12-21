import { isSupportedTill } from '../../src/pwa/device';

const UA = {
  winChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  winEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  linuxChrome:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  ipadSafari:
    'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  chromebook:
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  headless:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.6778.33 Safari/537.36',
};

describe('isSupportedTill', () => {
  it.each([
    ['Windows Chrome', UA.winChrome],
    ['Windows Edge', UA.winEdge],
    ['Linux Chrome', UA.linuxChrome],
    ['Android Chrome tablet', UA.androidTablet],
    ['automation (HeadlessChrome)', UA.headless],
  ])('allows %s', (_n, ua) => {
    expect(isSupportedTill(ua, 0)).toBe(true);
  });

  it.each([
    ['iPad Safari', UA.ipadSafari, 5],
    ['iPadOS desktop-mode Safari with touch', UA.macSafari, 5],
    ['iPadOS desktop-mode Chrome-like UA with touch', UA.macChrome, 5],
    ['iPhone Safari', UA.iphoneSafari, 5],
    ['iPhone Chrome (CriOS)', UA.iphoneChrome, 5],
    ['macOS Safari', UA.macSafari, 0],
    ['macOS Chrome (not in the decided list)', UA.macChrome, 0],
    ['ChromeOS (Chromebook, not in release 1)', UA.chromebook, 0],
    ['Firefox', UA.firefox, 0],
    ['empty UA', '', 0],
  ])('refuses %s', (_n, ua, touch) => {
    expect(isSupportedTill(ua, touch)).toBe(false);
  });
});
