import { useSyncExternalStore } from 'react';
import type { StaffUser, UserId } from '../core';
import { activeUsers, session as defaultSession } from './session';
import type { Session, VerifyResult } from './session';

const SUPERVISOR_ROLES = ['supervisor', 'manager'] as const;

export interface SupervisorRequest {
  id: number;
  reason: string;
  /** `pin` is only passed through when the request was made with `requireSupervisorWithPin`. */
  resolve: (r: { supervisorId: UserId; pin?: string } | null) => void;
}

export type SupervisorVerify = 'ok' | 'bad-pin' | 'locked' | 'no-pin' | 'not-supervisor';

export interface Supervisor {
  /** Ask for a supervisor/manager PIN. Resolves null on cancel. Only ever resolves with a supervisor/manager id. */
  requireSupervisor(reason: string): Promise<{ supervisorId: UserId } | null>;
  /**
   * Same prompt, but also hands back the PIN that was just verified, for forwarding to the hub's print
   * resolve endpoint (which re-checks it). Never store the PIN.
   */
  requireSupervisorWithPin(reason: string): Promise<{ supervisorId: UserId; pin: string } | null>;
  /** Supervisors and managers who can approve (active only). */
  approvers(): StaffUser[];
  /** Re-checks the role and the PIN against the master cache (no hub call). */
  verify(userId: UserId, pin: string): Promise<SupervisorVerify>;
  /** The request the host should show now. */
  current(): SupervisorRequest | null;
  subscribe(fn: () => void): () => void;
  session: Session;
}

export interface SupervisorDeps {
  session: Session;
  users: () => StaffUser[];
}

export function createSupervisor(deps: SupervisorDeps): Supervisor {
  const queue: SupervisorRequest[] = [];
  const listeners = new Set<() => void>();
  let seq = 0;
  let head: SupervisorRequest | null = null;
  const emit = (): void => {
    head = queue[0] ?? null;
    for (const l of [...listeners]) l();
  };

  const approvers = (): StaffUser[] =>
    deps
      .users()
      .filter((u) => u.active && (SUPERVISOR_ROLES as readonly string[]).includes(u.role));

  const request = (reason: string): Promise<{ supervisorId: UserId; pin?: string } | null> =>
    new Promise((resolve) => {
      const req: SupervisorRequest = {
        id: ++seq,
        reason,
        resolve: (r) => {
          const i = queue.indexOf(req);
          if (i >= 0) queue.splice(i, 1);
          emit();
          resolve(r);
        },
      };
      queue.push(req);
      emit();
    });

  return {
    session: deps.session,
    approvers,
    current: () => head,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async verify(userId, pin) {
      const r: VerifyResult = await deps.session.verifyUser(userId, pin, SUPERVISOR_ROLES);
      return r === 'not-allowed' ? 'not-supervisor' : r;
    },
    requireSupervisor(reason) {
      return request(reason).then((r) => (r === null ? null : { supervisorId: r.supervisorId }));
    },
    async requireSupervisorWithPin(reason) {
      const r = await request(reason);
      return r === null || r.pin === undefined
        ? null
        : { supervisorId: r.supervisorId, pin: r.pin };
    },
  };
}

export const supervisor: Supervisor = createSupervisor({
  session: defaultSession,
  users: activeUsers,
});

export const requireSupervisor = (reason: string): Promise<{ supervisorId: UserId } | null> =>
  supervisor.requireSupervisor(reason);

export const requireSupervisorWithPin = (
  reason: string,
): Promise<{ supervisorId: UserId; pin: string } | null> =>
  supervisor.requireSupervisorWithPin(reason);

export function useSupervisorRequest(s: Supervisor): SupervisorRequest | null {
  return useSyncExternalStore(s.subscribe, s.current);
}
