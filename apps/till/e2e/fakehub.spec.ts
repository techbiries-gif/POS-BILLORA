import { test, expect } from './fixtures/seed';
import { TimeResponseSchema } from '../src/contracts';

test('fake hub serves the till and /v1/time on one origin; offline kills the API only', async ({
  page,
  hub,
  gotoTill,
}) => {
  await gotoTill('/');
  await expect(page.getByRole('heading', { name: 'Pair this till' })).toBeVisible();

  const body: unknown = await page.evaluate(async () => (await fetch('/v1/time')).json());
  expect(TimeResponseSchema.safeParse(body).success).toBe(true);

  hub.setOffline(true);
  const failed = await page.evaluate(async () => {
    try {
      await fetch('/v1/time');
      return false;
    } catch {
      return true;
    }
  });
  expect(failed).toBe(true);

  // static files keep serving while the API is down
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Pair this till' })).toBeVisible();

  hub.setOffline(false);
  const ok = await page.evaluate(async () => (await fetch('/v1/time')).status);
  expect(ok).toBe(200);
  expect(hub.contractErrors()).toEqual([]);
});

test('pairing codes are accepted and rejected per the contract', async ({
  hub,
  page,
  gotoTill,
}) => {
  await gotoTill('/');
  const result = await page.evaluate(async () => {
    const pair = await fetch('/v1/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'ABCDE-12345', deviceLabel: 'e2e' }),
    });
    const bad = await fetch('/v1/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'NOPE', deviceLabel: 'e2e' }),
    });
    return {
      pair: pair.status,
      pairBody: (await pair.json()) as { tillToken: string },
      bad: bad.status,
    };
  });
  expect(result.pair).toBe(200);
  expect(result.bad).toBe(403);
  expect(result.pairBody.tillToken).toContain('till-1');
  expect(hub.events()).toEqual([]);
});

test('the fake hub answers like the real one: 401 unauthorized and 400 invalid_request', async ({
  hub,
  page,
  gotoTill,
}) => {
  await gotoTill('/');
  const r = await page.evaluate(async () => {
    const json = { 'content-type': 'application/json' };
    const noAuth = await fetch('/v1/master');
    const pair = await fetch('/v1/pair', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ pairingCode: 'ABCDE-12345', deviceLabel: 'e2e' }),
    });
    const { tillToken } = (await pair.json()) as { tillToken: string };
    const auth = { ...json, authorization: `Bearer ${tillToken}` };
    const emptyBatch = await fetch('/v1/events', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ events: [] }),
    });
    const badJob = await fetch('/v1/print', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        jobId: 'not-a-uuid',
        sourceEventId: null,
        doc: [],
        kickDrawer: false,
      }),
    });
    const badLimit = await fetch('/v1/tills/me/events?limit=5000', { headers: auth });
    return {
      noAuth: [noAuth.status, (await noAuth.json()) as unknown],
      emptyBatch: emptyBatch.status,
      badJob: badJob.status,
      badLimit: badLimit.status,
    };
  });
  expect(r.noAuth).toEqual([401, { error: 'unauthorized' }]);
  expect(r.emptyBatch).toBe(400);
  expect(r.badJob).toBe(400);
  expect(r.badLimit).toBe(400);
  expect(hub.contractErrors()).toEqual([]);
});
