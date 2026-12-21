import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sampleMaster } from '@pos-base/core/testing';
import type { BusinessId, EventId, StoreId, TillId, UserId } from '../../src/core';
import { createTillDb, type TillDb } from '../../src/db/schema';
import { createJournal } from '../../src/db/journal';
import { createCartStore, setCartStore, cartStore } from '../../src/sale/cartStore';
import { uuidv7 } from '../../src/ids';
import { VoidLineDialog } from '../../src/screens/VoidLineDialog';

const ana = 'user-1001' as UserId;
let db: TillDb;
let lineId: string;
const onClose = vi.fn();

const mount = () => {
  const journal = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date('2026-12-07T10:00:00.000Z'),
    newEventId: () => uuidv7() as EventId,
  });
  return journal.load().then(() => {
    render(
      <VoidLineDialog
        lineId={lineId}
        actorId={ana}
        onClose={onClose}
        deps={{ journal, requireSupervisor: () => Promise.resolve(null) }}
      />,
    );
  });
};

beforeEach(() => {
  onClose.mockReset();
  db = createTillDb(`voiddlg-${uuidv7()}`);
  let i = 0;
  const master = sampleMaster();
  setCartStore(createCartStore({ db, master: () => master, newId: () => `id-${++i}` }));
  lineId = cartStore().addPlu('plu-adobo');
});

describe('VoidLineDialog', () => {
  it('shows the line and keeps Confirm disabled until a reason is picked', async () => {
    await mount();
    expect(screen.getByText('Chicken Adobo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm void' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Wrong item' }));
    expect(screen.getByRole('button', { name: 'Confirm void' })).toBeEnabled();
  });

  it('Other needs text before Confirm enables', async () => {
    await mount();
    await userEvent.click(screen.getByRole('radio', { name: 'Other' }));
    expect(screen.getByRole('button', { name: 'Confirm void' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Describe the reason'), 'Guest left');
    expect(screen.getByRole('button', { name: 'Confirm void' })).toBeEnabled();
  });

  it('confirming journals line.voided, voids the line and closes', async () => {
    await mount();
    await userEvent.click(screen.getByRole('radio', { name: 'Wrong item' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm void' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    const rows = await db.journal.orderBy('seq').toArray();
    expect(rows.map((r) => r.type)).toEqual(['line.voided']);
    expect(rows[0]?.actorId).toBe(ana);
    expect(cartStore().getView()?.cart.lines[0]?.voided).toBe(true);
  });

  it('Cancel leaves the line intact', async () => {
    await mount();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(await db.journal.count()).toBe(0);
    expect(cartStore().getView()?.cart.lines[0]?.voided).toBeUndefined();
  });
});
