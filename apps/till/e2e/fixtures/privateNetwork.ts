import { networkInterfaces } from 'node:os';

/** First non-internal RFC 1918 IPv4 address of this machine, or undefined when there is none. */
export function firstPrivateIPv4(): string | undefined {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [o1 = 0, o2 = 0] = a.address.split('.').map(Number);
      if (o1 === 10 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168)) {
        return a.address;
      }
    }
  }
  return undefined;
}
