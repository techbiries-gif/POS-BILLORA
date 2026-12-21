import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JournalEvent } from '@pos-base/core';
import {
  CloudAuthRevokedError,
  CloudRejectedError,
  CloudUnavailableError,
} from '../src/cloud/client.js';
import { RemoteCloud, startFakeCloudServer } from '../test-support/fake-cloud-server.js';
import type { FakeCloudServer } from '../test-support/fake-cloud-server.js';
import { chainFor } from '../test-support/fixtures.js';
import { startSystemHub } from '../test-support/system-hub.js';
import type { SystemHub } from '../test-support/system-hub.js';
import { systemMaster } from '../test-support/system-master.js';

let dir: string;
let cloudSrv: FakeCloudServer | undefined;
let hub: SystemHub | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-hub-'));
});
afterEach(async () => {
  await hub?.kill();
  await cloudSrv?.stop();
  hub = undefined;
  cloudSrv = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}\n${hub?.logs() ?? ''}`);
};

const post = async (
  url: string,
  p: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; json: Record<string, unknown> }> => {
  const res = await fetch(`${url}${p}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};

describe('RemoteCloud', () => {
  it('round-trips results and error classes; an unreachable server is unavailable', async () => {
    cloudSrv = await startFakeCloudServer({});
    const remote = new RemoteCloud(cloudSrv.url, 2000);
    await expect(remote.pullMaster(0)).rejects.toBeInstanceOf(CloudRejectedError);
    await expect(remote.claim('nope')).rejects.toMatchObject({ status: 400 });
    cloudSrv.cloud.revoke();
    await expect(remote.tillCursors()).rejects.toBeInstanceOf(CloudAuthRevokedError);
    cloudSrv.cloud.setOnline(false);
    await expect(remote.tillCursors()).rejects.toBeInstanceOf(CloudUnavailableError);
    const chain = chainFor('till-1', 2);
    const url = cloudSrv.url;
    await cloudSrv.stop();
    cloudSrv = undefined;
    await expect(new RemoteCloud(url, 2000).pushEvents(chain)).rejects.toBeInstanceOf(
      CloudUnavailableError,
    );
  });
});

describe('system hub process', () => {
  it('serves the till, pairs, ingests, survives SIGKILL and syncs everything exactly once', async () => {
    const sys = systemMaster({ printerHost: '10.0.0.9', printerPort: 9100 });
    cloudSrv = await startFakeCloudServer({ master: sys.master });
    const tillDist = path.join(dir, 'till-dist');
    fs.mkdirSync(tillDist);
    fs.writeFileSync(path.join(tillDist, 'index.html'), '<!doctype html><title>till</title>');
    hub = await startSystemHub({
      dataDir: path.join(dir, 'data'),
      tillDistDir: tillDist,
      cloudUrl: cloudSrv.url,
    });
    const url = hub.url;

    expect(await (await fetch(`${url}/`)).text()).toContain('<title>till</title>');
    expect((await fetch(`${url}/v1/time`)).status).toBe(200);

    let token = '';
    await until('master pulled and pairing works', async () => {
      const r = await post(url, '/v1/pair', {
        pairingCode: sys.pairingCode,
        deviceLabel: 'system-test',
      });
      if (r.status === 200) token = r.json.tillToken as string;
      return r.status === 200;
    });

    const chain: JournalEvent[] = chainFor('till-1', 5);
    const send = async (events: JournalEvent[]): Promise<void> => {
      const r = await post(url, '/v1/events', { events }, token);
      expect(r.status).toBe(200);
    };
    await send(chain.slice(0, 3));
    await hub.kill();
    await hub.restart();
    await send(chain.slice(3));

    await until('all 5 events in the fake cloud', () => cloudSrv!.cloud.events().length >= 5);
    // A little longer, to catch late duplicates.
    await new Promise((r) => setTimeout(r, 500));
    const got = cloudSrv.cloud.events();
    expect(got.map((e) => e.eventId).sort()).toEqual(chain.map((e) => e.eventId).sort());
    expect(got.map((e) => e.seq).sort()).toEqual([1, 2, 3, 4, 5]);
  }, 30_000);
});
