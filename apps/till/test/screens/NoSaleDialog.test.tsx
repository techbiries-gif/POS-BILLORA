import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserId } from '../../src/core';
import { NoSaleDialog } from '../../src/screens/NoSaleDialog';

const ana = 'user-1001' as UserId;

describe('NoSaleDialog', () => {
  it('offers Change / Count / Other and keeps Open drawer disabled until a reason is picked', async () => {
    render(<NoSaleDialog actorId={ana} onOpened={vi.fn()} onClose={vi.fn()} />);
    for (const n of ['Change', 'Count', 'Other'])
      expect(screen.getByRole('radio', { name: n })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open drawer' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Count' }));
    expect(screen.getByRole('button', { name: 'Open drawer' })).toBeEnabled();
  });

  it('Other needs a note before Open drawer enables', async () => {
    render(<NoSaleDialog actorId={ana} onOpened={vi.fn()} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Other' }));
    expect(screen.getByRole('button', { name: 'Open drawer' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Describe the reason'), 'tip jar');
    expect(screen.getByRole('button', { name: 'Open drawer' })).toBeEnabled();
  });
});
