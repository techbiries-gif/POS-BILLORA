import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from './adminTestkit';

const row = {
  id: true,
  supplier_name: 'Skyshare Labs',
  supplier_address: '1 Tech St',
  supplier_tin: '987654321',
  accreditation_no: 'ACC-1',
  accreditation_issued_on: '2026-01-02',
  accreditation_valid_until: null,
};

describe('SupplierSettings', () => {
  it('loads the record, saves it with a 9-digit TIN and shows Saved', async () => {
    const fake = adminFake({ platform_settings: [row] });
    renderApp(<App />, fake.client, '/admin/supplier');
    const tin = await screen.findByLabelText('Supplier TIN');
    expect(tin).toHaveValue('987-654-321');
    expect(
      screen.getByText('Printed in the footer of every receipt, for every business.'),
    ).toBeInTheDocument();
    await userEvent.clear(tin);
    await userEvent.type(tin, '111222333');
    await userEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    await waitFor(() => expect(fake.upsert).toHaveBeenCalled());
    expect(fake.upsert).toHaveBeenCalledWith('platform_settings', {
      id: true,
      supplier_name: 'Skyshare Labs',
      supplier_address: '1 Tech St',
      supplier_tin: '111222333',
      accreditation_no: 'ACC-1',
      accreditation_issued_on: '2026-01-02',
      accreditation_valid_until: null,
    });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  it('works with no record yet and validates required fields', async () => {
    const fake = adminFake({ platform_settings: [] });
    renderApp(<App />, fake.client, '/admin/supplier');
    await userEvent.click(await screen.findByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText('Supplier name is required')).toBeInTheDocument();
    expect(screen.getByText(/TIN must be 9 digits/)).toBeInTheDocument();
    expect(screen.getByText('Accreditation number is required')).toBeInTheDocument();
    expect(fake.upsert).not.toHaveBeenCalled();
  });
});
