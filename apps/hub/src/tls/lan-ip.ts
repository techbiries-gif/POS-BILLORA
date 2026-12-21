import * as os from 'node:os';
import type { CloudClient } from '../cloud/client.js';

export const firstLanIpv4 = (): string | undefined => {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return undefined;
};

export interface LanIpWatch {
  /** Check now; resolves once any cloud call has settled. */
  tick(): Promise<void>;
  stop(): void;
}

/**
 * Tell the cloud this hub's LAN IP at start and whenever it changes, so the
 * DNS name keeps pointing at the hub. A failed update (cloud unreachable) is
 * retried at the next tick.
 */
export const startLanIpWatch = (opts: {
  cloud: CloudClient;
  getIp?: () => string | undefined;
  intervalMs?: number;
}): LanIpWatch => {
  const getIp = opts.getIp ?? firstLanIpv4;
  let last: string | undefined;
  let busy: Promise<void> | undefined;

  const run = async (): Promise<void> => {
    const ip = getIp();
    if (ip === undefined || ip === last) return;
    try {
      await opts.cloud.setLanIp(ip);
      last = ip;
    } catch {
      // CloudUnavailableError or otherwise: leave `last` unchanged, retry next tick.
    }
  };
  const tick = (): Promise<void> => {
    busy ??= run().finally(() => {
      busy = undefined;
    });
    return busy;
  };

  void tick();
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 30_000);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
};
