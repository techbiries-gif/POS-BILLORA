import { describe, it, expect, vi } from 'vitest';
import { createHelperClient, compareVersions } from '../../src/print/helperClient';

const hello = (version: string): Response =>
  new Response(
    JSON.stringify({ name: 'pos-print-helper', version, apiVersion: 1, platform: 'windows' }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );

describe('compareVersions', () => {
  it('compares numerically per part', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });
});

describe('probeHelper', () => {
  it('present when hello is valid and version is new enough', async () => {
    const h = createHelperClient({
      fetch: () => Promise.resolve(hello('1.2.0')),
      minVersion: () => '1.0.0',
    });
    expect(await h.probe()).toBe('present');
    expect(h.status()).toBe('present');
  });

  it('outdated when the version is lower than the hub minimum', async () => {
    const h = createHelperClient({
      fetch: () => Promise.resolve(hello('0.9.0')),
      minVersion: () => '1.0.0',
    });
    expect(await h.probe()).toBe('outdated');
  });

  it('absent when nothing answers or the body is not a helper', async () => {
    const down = createHelperClient({
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
      minVersion: () => null,
      permissionState: () => Promise.resolve(null),
    });
    expect(await down.probe()).toBe('absent');
    const odd = createHelperClient({
      fetch: () => Promise.resolve(new Response('{"hi":1}', { status: 200 })),
      minVersion: () => null,
    });
    expect(await odd.probe()).toBe('absent');
  });

  it('blocked when fetch fails and local-network-access is denied', async () => {
    const h = createHelperClient({
      fetch: () => Promise.reject(new TypeError('Failed to fetch')),
      minVersion: () => null,
      permissionState: () => Promise.resolve('denied'),
    });
    expect(await h.probe()).toBe('blocked');
  });

  it('absent (not blocked) when permission is granted or unsupported', async () => {
    const f = (): Promise<Response> => Promise.reject(new TypeError('x'));
    expect(
      await createHelperClient({
        fetch: f,
        minVersion: () => null,
        permissionState: () => Promise.resolve('granted'),
      }).probe(),
    ).toBe('absent');
    expect(
      await createHelperClient({
        fetch: f,
        minVersion: () => null,
        permissionState: () => Promise.resolve(null),
      }).probe(),
    ).toBe('absent');
  });

  it('notifies subscribers when the status changes', async () => {
    const h = createHelperClient({
      fetch: () => Promise.resolve(hello('1.0.0')),
      minVersion: () => null,
    });
    const fn = vi.fn();
    h.subscribe(fn);
    await h.probe();
    expect(fn).toHaveBeenCalledTimes(1);
    await h.probe();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('helper print', () => {
  const req = { jobId: 'j1', printer: { host: '192.168.1.50', port: 9100 }, bytesBase64: 'AAAA' };
  it('parses the result', async () => {
    const f = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ jobId: 'j1', status: 'printed', duplicate: false }), {
          status: 200,
        }),
      ),
    );
    const h = createHelperClient({ fetch: f, minVersion: () => null });
    expect(await h.print(req)).toEqual({ jobId: 'j1', status: 'printed', duplicate: false });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries a transport failure once with the same jobId, then reports failed', async () => {
    const f = vi.fn(() => Promise.reject(new TypeError('x')));
    const h = createHelperClient({ fetch: f, minVersion: () => null });
    expect(await h.print(req)).toEqual({
      jobId: 'j1',
      status: 'failed',
      fault: 'offline',
      duplicate: false,
    });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('a non-200 answer is failed without a retry', async () => {
    const f = vi.fn(() =>
      Promise.resolve(new Response('{"error":"origin_not_allowed"}', { status: 403 })),
    );
    const h = createHelperClient({ fetch: f, minVersion: () => null });
    expect((await h.print(req)).status).toBe('failed');
    expect(f).toHaveBeenCalledTimes(1);
  });
});
