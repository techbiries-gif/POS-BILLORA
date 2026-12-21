import { useSyncExternalStore } from 'react';
import type { StaffUser, UserId } from '../core';
import { getMasterData } from '../sync/masterData';
import { checkPin } from './pin';

export const MAX_TRIES = 5;
export const LOCK_MS = 60_000;
export const IDLE_MS = 10 * 60_000;

export type LoginResult = 'ok' | 'bad-pin' | 'locked' | 'no-pin';
export type VerifyResult = LoginResult | 'not-allowed';
type Role = StaffUser['role'];

export interface SessionState {
  user: StaffUser | null;
}

export interface SessionDeps {
  /** Active staff (from the master cache — works with the hub offline). */
  users: () => StaffUser[];
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** Idle activity source (window in the app). */
  activityTarget?: EventTarget;
}

export interface Session {
  getSnapshot(): SessionState;
  subscribe(fn: () => void): () => void;
  /** Check a PIN for a user (optionally restricted to roles) without logging in; shares the lockout. */
  verifyUser(userId: UserId, pin: string, roles?: readonly Role[]): Promise<VerifyResult>;
  login(userId: UserId, pin: string): Promise<LoginResult>;
  logout(): void;
  /** Record user activity (resets the idle timer). */
  touch(): void;
  triesLeft(userId: UserId): number;
  lockedForMs(userId: UserId): number;
}

/**
 * The staff session. Wrong-PIN counts and lockouts live in memory per user id:
 * a page reload clears them (accepted for R1 — a reload needs physical access to the till).
 * PIN values are never stored or logged.
 */
export function createSession(deps: SessionDeps): Session {
  const now = deps.now ?? Date.now;
  const setT = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearT =
    deps.clearTimeout ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));

  let state: SessionState = { user: null };
  const listeners = new Set<() => void>();
  const fails = new Map<UserId, number>();
  const lockedUntil = new Map<UserId, number>();
  let idle: unknown = null;

  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  const set = (user: StaffUser | null): void => {
    state = { user };
    emit();
  };
  const stopIdle = (): void => {
    if (idle !== null) clearT(idle);
    idle = null;
  };
  const startIdle = (): void => {
    stopIdle();
    if (state.user === null) return;
    idle = setT(() => {
      idle = null;
      set(null);
    }, IDLE_MS);
  };

  const lockedForMs = (id: UserId): number => {
    const until = lockedUntil.get(id);
    if (until === undefined) return 0;
    const left = until - now();
    if (left <= 0) {
      lockedUntil.delete(id);
      fails.delete(id);
      return 0;
    }
    return left;
  };

  async function verifyUser(
    userId: UserId,
    pin: string,
    roles?: readonly Role[],
  ): Promise<VerifyResult> {
    const user = deps.users().find((u) => u.id === userId && u.active);
    if (!user) return 'bad-pin';
    if (roles && !roles.includes(user.role)) return 'not-allowed';
    if (lockedForMs(userId) > 0) return 'locked';
    const r = await checkPin(pin, user);
    if (r === 'no-pin') return 'no-pin';
    if (r === 'ok') {
      fails.delete(userId);
      return 'ok';
    }
    const n = (fails.get(userId) ?? 0) + 1;
    if (n >= MAX_TRIES) {
      lockedUntil.set(userId, now() + LOCK_MS);
      return 'locked';
    }
    fails.set(userId, n);
    return 'bad-pin';
  }

  const touch = (): void => {
    if (state.user !== null) startIdle();
  };

  if (deps.activityTarget) {
    for (const ev of ['pointerdown', 'keydown']) deps.activityTarget.addEventListener(ev, touch);
  }

  return {
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    verifyUser,
    async login(userId, pin) {
      const r = await verifyUser(userId, pin);
      if (r === 'ok') {
        const user = deps.users().find((u) => u.id === userId);
        set(user ?? null);
        startIdle();
        return 'ok';
      }
      return r === 'not-allowed' ? 'bad-pin' : r;
    },
    logout() {
      stopIdle();
      set(null);
    },
    touch,
    triesLeft: (id) => MAX_TRIES - (fails.get(id) ?? 0),
    lockedForMs,
  };
}

/** Active staff from the cached master data. */
export function activeUsers(): StaffUser[] {
  return (getMasterData()?.users ?? []).filter((u) => u.active);
}

export const session: Session = createSession({
  users: activeUsers,
  ...(typeof window !== 'undefined' ? { activityTarget: window } : {}),
});

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getSnapshot);
}
