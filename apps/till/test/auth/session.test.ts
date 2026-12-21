import { describe, expect, it } from 'vitest';
import { sampleMaster } from '@pos-base/core/testing';
import { createSession } from '../../src/auth/session';

interface Timer {
  at: number;
  fn: () => void;
}

function rig() {
  let t = 1_000_000;
  const timers = new Set<Timer>();
  const users = sampleMaster().users;
  const session = createSession({
    users: () => users,
    now: () => t,
    setTimeout: (fn, ms) => {
      const timer = { at: t + ms, fn };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (h) => {
      timers.delete(h as Timer);
    },
  });
  const advance = (ms: number): void => {
    t += ms;
    for (const timer of [...timers]) {
      if (timer.at <= t) {
        timers.delete(timer);
        timer.fn();
      }
    }
  };
  return { session, advance };
}

describe('session', () => {
  it('logs in with the right PIN and out again', async () => {
    const { session } = rig();
    expect(await session.login('user-1001', '2580')).toBe('ok');
    expect(session.getSnapshot().user?.name).toBeTruthy();
    session.logout();
    expect(session.getSnapshot().user).toBeNull();
  }, 20_000);

  it('counts wrong PINs; the 5th locks the user for 60 s, then it expires', async () => {
    const { session, advance } = rig();
    for (let i = 0; i < 4; i++) expect(await session.login('user-1001', '0000')).toBe('bad-pin');
    expect(session.triesLeft('user-1001')).toBe(1);
    expect(await session.login('user-1001', '0000')).toBe('locked');
    // even the right PIN is refused while locked
    expect(await session.login('user-1001', '2580')).toBe('locked');
    expect(session.lockedForMs('user-1001')).toBeGreaterThan(0);
    advance(60_000);
    expect(session.lockedForMs('user-1001')).toBe(0);
    expect(await session.login('user-1001', '2580')).toBe('ok');
  }, 30_000);

  it('lockout is per user', async () => {
    const { session } = rig();
    for (let i = 0; i < 5; i++) await session.login('user-1001', '0000');
    expect(await session.login('user-2001', '1470')).toBe('ok');
  }, 30_000);

  it('logs out after 10 minutes idle; activity resets the timer', async () => {
    const { session, advance } = rig();
    await session.login('user-1001', '2580');
    advance(9 * 60_000);
    session.touch();
    advance(9 * 60_000);
    expect(session.getSnapshot().user).not.toBeNull();
    advance(60_000);
    expect(session.getSnapshot().user).toBeNull();
  }, 20_000);

  it('an unknown user cannot log in', async () => {
    const { session } = rig();
    expect(await session.login('nope', '2580')).toBe('bad-pin');
  });
});
