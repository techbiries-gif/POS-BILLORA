import { describe, it, expect, afterEach } from 'vitest';
import { acquireTillLock, requestPersistentStorage } from '../../src/db/singleTab';

const setLocks = (v: unknown): void => {
  Object.defineProperty(navigator, 'locks', { value: v, configurable: true });
};
const setStorage = (v: unknown): void => {
  Object.defineProperty(navigator, 'storage', { value: v, configurable: true });
};

afterEach(() => {
  setLocks(undefined);
  setStorage(undefined);
});

describe('acquireTillLock', () => {
  it("returns 'held-elsewhere' when the lock is taken", async () => {
    let opts: unknown;
    setLocks({
      request: (_n: string, o: unknown, cb: (l: unknown) => Promise<unknown>) => {
        opts = o;
        return cb(null);
      },
    });
    expect(await acquireTillLock()).toBe('held-elsewhere');
    expect(opts).toEqual({ ifAvailable: true });
  });
  it("returns 'acquired' and holds the lock", async () => {
    let name = '';
    setLocks({
      request: (n: string, _o: unknown, cb: (l: unknown) => Promise<unknown>) => {
        name = n;
        return cb({ name: n });
      },
    });
    expect(await acquireTillLock()).toBe('acquired');
    expect(name).toBe('pos-till');
  });
  it("falls back to 'acquired' when Web Locks is unsupported", async () => {
    expect(await acquireTillLock()).toBe('acquired');
  });
});

describe('requestPersistentStorage', () => {
  it('returns false when unsupported', async () => {
    expect(await requestPersistentStorage()).toBe(false);
  });
  it('returns the persist() result', async () => {
    setStorage({ persist: () => Promise.resolve(true) });
    expect(await requestPersistentStorage()).toBe(true);
  });
});
