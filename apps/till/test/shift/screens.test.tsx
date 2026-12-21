import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  centavos,
  type BusinessId,
  type EventId,
  type StoreId,
  type TillId,
  type UserId,
} from '../../src/core';
import { createTillDb } from '../../src/db/schema';
import { setTillDb } from '../../src/db/instance';
import { createJournal, setJournal } from '../../src/db/journal';
import { uuidv7 } from '../../src/ids';
import { ShiftOpenScreen } from '../../src/screens/ShiftOpenScreen';
import { ShiftCloseScreen } from '../../src/screens/ShiftCloseScreen';
import { openShift } from '../../src/shift/shift';
import { applyPesoKey, pesoValue } from '../../src/shift/pesoEntry';

const ana = '1001' as UserId;

beforeEach(async () => {
  const db = createTillDb(`till-${uuidv7()}`);
  setTillDb(db);
  const j = createJournal(db, {
    identity: () => ({
      businessId: 'biz-1' as BusinessId,
      storeId: 'store-1' as StoreId,
      tillId: 'till-1' as TillId,
    }),
    cutoff: () => '05:00',
    now: () => new Date(),
    newEventId: () => uuidv7() as EventId,
  });
  await j.load();
  setJournal(j);
});

const type = async (digits: string): Promise<void> => {
  for (const ch of digits) {
    await userEvent.click(screen.getByRole('button', { name: ch }));
  }
};

describe('peso entry', () => {
  it('builds and parses a peso string', () => {
    let b = '';
    for (const k of ['2', '0', '0', '0', '.', '0', '0', '5']) b = applyPesoKey(b, k);
    expect(b).toBe('2000.00');
    expect(pesoValue(b)).toBe(200000);
    expect(pesoValue('')).toBe(0);
  });
});

describe('ShiftOpenScreen', () => {
  it('opens a shift with a P2,000.00 float', async () => {
    const onOpened = vi.fn();
    render(<ShiftOpenScreen actorId={ana} onOpened={onOpened} />);
    expect(screen.getByRole('heading', { name: 'Open shift' })).toBeInTheDocument();
    await type('2000');
    expect(screen.getByRole('status')).toHaveTextContent('₱2,000.00');
    await userEvent.click(screen.getByRole('button', { name: 'Open shift' }));
    await waitFor(() => expect(onOpened).toHaveBeenCalledOnce());
  });

  it('shows a clear error when a shift is already open', async () => {
    await openShift(centavos(100), ana);
    render(<ShiftOpenScreen actorId={ana} onOpened={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open shift' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already open');
  });
});

describe('ShiftCloseScreen', () => {
  it.each([
    ['2000', 'Balanced', '₱0.00'],
    ['1950', 'Short', '₱50.00'],
    ['2010', 'Over', '₱10.00'],
  ])('declared %s shows %s %s', async (declared, label, amount) => {
    await openShift(centavos(200000), ana);
    const onClosed = vi.fn();
    render(<ShiftCloseScreen actorId={ana} onClosed={onClosed} />);
    await type(declared);
    await userEvent.click(screen.getByRole('button', { name: 'Close shift' }));
    const row = await screen.findByTestId('variance');
    expect(row).toHaveTextContent(label);
    expect(row).toHaveTextContent(amount);
    expect(screen.getByText('Expected cash').parentElement).toHaveTextContent('₱2,000.00');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClosed).toHaveBeenCalledOnce();
  });
});
