import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { sampleMaster } from '@pos-base/core/testing';
import { createSession } from '../../src/auth/session';
import { createSupervisor } from '../../src/auth/supervisor';
import { SupervisorHost } from '../../src/auth/SupervisorPrompt';

afterEach(() => {
  cleanup();
});

function rig() {
  const users = sampleMaster().users;
  const session = createSession({ users: () => users });
  const sup = createSupervisor({ session, users: () => users });
  return { session, sup };
}

function typePin(pin: string): void {
  for (const d of pin) fireEvent.click(screen.getByRole('button', { name: d }));
}

describe('requireSupervisor', () => {
  it('lists only supervisors and managers, never cashiers', async () => {
    const { sup } = rig();
    render(<SupervisorHost supervisor={sup} />);
    void sup.requireSupervisor('Void line');
    await screen.findByRole('dialog', { name: /Supervisor approval/ });
    expect(screen.getByText('Void line')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Ana/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Ben/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Carla/ })).toBeTruthy();
  });

  it('resolves the supervisor id on the right PIN', async () => {
    const { sup } = rig();
    render(<SupervisorHost supervisor={sup} />);
    const p = sup.requireSupervisor('Void line');
    fireEvent.click(await screen.findByRole('button', { name: /Ben/ }));
    typePin('1470');
    await expect(p).resolves.toEqual({ supervisorId: 'user-2001' });
  }, 20_000);

  it('wrong PIN shows an alert and does not resolve; cancel resolves null', async () => {
    const { sup } = rig();
    render(<SupervisorHost supervisor={sup} />);
    const p = sup.requireSupervisor('Void line');
    fireEvent.click(await screen.findByRole('button', { name: /Ben/ }));
    typePin('0000');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Wrong PIN/));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(p).resolves.toBeNull();
  }, 20_000);

  it('a cashier cannot satisfy it (role re-checked)', async () => {
    const { sup } = rig();
    expect(await sup.verify('user-1001', '2580')).toBe('not-supervisor');
  }, 20_000);

  it('works with no hub client configured (master cache only)', async () => {
    const { sup } = rig();
    expect(await sup.verify('user-2001', '1470')).toBe('ok');
  }, 20_000);
});
