import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createConnectivity } from '../../src/sync/connectivity';
import { createHubClient, HubError, HubUnreachable } from '../../src/sync/hubClient';

const HUB_NOW = '2026-12-07T10:00:00.000Z';

describe('connectivity', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T09:59:00.000Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('goes standalone after 2 consecutive failed probes and online on one success', async () => {
    const probe = vi.fn<() => Promise<{ now: string }>>().mockRejectedValue(new Error('down'));
    const c = createConnectivity({ probe });
    const changes: string[] = [];
    c.onChange((s) => changes.push(s));
    c.start();
    expect(c.getSnapshot().state).toBe('online');
    await vi.advanceTimersByTimeAsync(10_000); // first probe fails
    expect(c.getSnapshot().state).toBe('online');
    await vi.advanceTimersByTimeAsync(2_000); // second probe fails
    expect(c.getSnapshot().state).toBe('standalone');
    expect(changes).toEqual(['standalone']);

    probe.mockResolvedValue({ now: HUB_NOW });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(c.getSnapshot().state).toBe('online');
    expect(changes).toEqual(['standalone', 'online']);
    c.stop();
  });

  it('backs off 2s -> 60s while standalone', async () => {
    const probe = vi.fn<() => Promise<{ now: string }>>().mockRejectedValue(new Error('down'));
    const c = createConnectivity({ probe });
    c.start();
    await vi.advanceTimersByTimeAsync(10_000 + 2_000 + 4_000 + 8_000 + 16_000 + 32_000 + 60_000);
    expect(probe.mock.calls.length).toBe(7);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(probe.mock.calls.length).toBe(7);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(probe.mock.calls.length).toBe(8);
    c.stop();
  });

  it('computes clockSkewMs as hub time minus local time', async () => {
    const probe = vi.fn().mockResolvedValue({ now: HUB_NOW });
    const c = createConnectivity({ probe });
    c.start();
    c.wake();
    await vi.advanceTimersByTimeAsync(0);
    const snap = c.getSnapshot();
    expect(snap.state).toBe('online');
    expect(snap.lastSeenAt).not.toBeNull();
    // local clock is 09:59:00, hub says 10:00:00
    expect(snap.clockSkewMs).toBe(60_000);
    c.stop();
  });

  it('reportSeen / reportFailure from other callers drive the same state', () => {
    const c = createConnectivity({ probe: () => Promise.resolve({ now: HUB_NOW }) });
    c.reportFailure();
    c.reportFailure();
    expect(c.getSnapshot().state).toBe('standalone');
    c.reportSeen();
    expect(c.getSnapshot().state).toBe('online');
  });

  it('subscribe notifies on snapshot change', () => {
    const c = createConnectivity({ probe: () => Promise.resolve({ now: HUB_NOW }) });
    const fn = vi.fn();
    const off = c.subscribe(fn);
    c.reportSeen(HUB_NOW);
    expect(fn).toHaveBeenCalled();
    off();
  });
});

describe('hub client', () => {
  const hooks = () => ({ onSeen: vi.fn(), onFailure: vi.fn() });

  it('parses /v1/time and reports seen with the hub time', async () => {
    const h = hooks();
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          now: HUB_NOW,
          clockSynced: true,
          hubId: 'h',
          apiVersion: 1,
          minHelperVersion: '1.0.0',
        }),
        { status: 200 },
      ),
    );
    const client = createHubClient('http://hub', null, { fetch: fetchFn, hooks: h });
    const t = await client.time();
    expect(t.hubId).toBe('h');
    expect(h.onSeen).toHaveBeenCalledWith(HUB_NOW);
  });

  it('turns a contract-violating response into HubError, not a crash', async () => {
    const h = hooks();
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ nope: 1 }), { status: 200 }));
    const client = createHubClient('http://hub', 'tok', { fetch: fetchFn, hooks: h });
    await expect(client.cursor()).rejects.toBeInstanceOf(HubError);
  });

  it('maps non-2xx to HubError with parsed body, and network failure to HubUnreachable', async () => {
    const h = hooks();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'pairing_code_invalid' }), { status: 403 }),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const client = createHubClient('http://hub', null, { fetch: fetchFn, hooks: h });
    const err = await client.pair({ pairingCode: 'x', deviceLabel: 'y' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HubError);
    expect((err as HubError).status).toBe(403);
    expect((err as HubError).body).toEqual({ error: 'pairing_code_invalid' });
    await expect(client.time()).rejects.toBeInstanceOf(HubUnreachable);
    expect(h.onFailure).toHaveBeenCalledTimes(1);
  });

  it('a TypeError (refused or reset) and a timeout both give HubUnreachable, never "request not sent"', async () => {
    const fetchFn = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    const client = createHubClient('http://hub', 'tok', { fetch: fetchFn, hooks: hooks() });
    const a = await client.time().catch((e: unknown) => e);
    const b = await client.time().catch((e: unknown) => e);
    expect(a).toBeInstanceOf(HubUnreachable);
    expect(b).toBeInstanceOf(HubUnreachable);
    expect('requestNotSent' in (a as object)).toBe(false);
  });

  it('master() returns not-modified on 304 and lookupInvoice null on 404; sends bearer', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }));
    const client = createHubClient('http://hub', 'tok', { fetch: fetchFn, hooks: hooks() });
    expect(await client.master(3)).toBe('not-modified');
    expect(await client.lookupInvoice('till-1' as never, '0000000001')).toBeNull();
    const init = fetchFn.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok');
    expect(String(fetchFn.mock.calls[0]?.[0])).toBe('http://hub/v1/master?since=3');
  });
});
