import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from '../admin/adminTestkit';
import { BUSINESS, menuFake } from '../menu/menuTestkit';

const STORES = [
  { id: 's1', business_id: 'b1', name: 'Makati', active: true },
  { id: 's2', business_id: 'b1', name: 'Cebu', active: true },
];
const STAFF = [
  {
    id: 'u1',
    business_id: 'b1',
    employee_no: '001',
    name: 'Ana Cruz',
    role: 'cashier',
    store_ids: [],
    active: true,
    has_pin: true,
  },
  {
    id: 'u2',
    business_id: 'b1',
    employee_no: '002',
    name: 'Ben Reyes',
    role: 'supervisor',
    store_ids: ['s2'],
    active: false,
    has_pin: false,
  },
];

function fn(body: unknown, status = 400) {
  return () => ({
    data: null,
    error: {
      message: 'Edge Function returned a non-2xx status code',
      context: jsonResponse(body, status),
    },
  });
}
function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status });
}

function setup(invoke?: () => { data: unknown; error: unknown }) {
  const fake = menuFake({ stores: STORES, staff_public: STAFF, staff: [] });
  if (invoke) {
    (fake.invoke as unknown as { mockImplementation: (f: unknown) => void }).mockImplementation(
      async () => invoke(),
    );
  }
  return fake;
}

async function openDialog(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Set PIN for ${name}` }));
  return screen.getByRole('dialog');
}

describe('StaffList', () => {
  it('shows PIN status from has_pin, stores and status', async () => {
    renderApp(<App />, setup().client, '/staff');
    const ana = (await screen.findByText('Ana Cruz')).closest('tr') as HTMLElement;
    expect(within(ana).getByText('PIN set')).toBeInTheDocument();
    expect(within(ana).getByText('All stores')).toBeInTheDocument();
    expect(within(ana).getByText('Active')).toBeInTheDocument();
    const ben = screen.getByText('Ben Reyes').closest('tr') as HTMLElement;
    expect(within(ben).getByText('No PIN')).toBeInTheDocument();
    expect(within(ben).getByText('Cebu')).toBeInTheDocument();
    expect(within(ben).getByText('Inactive')).toBeInTheDocument();
    expect(within(ben).getByText('Supervisor')).toBeInTheDocument();
  });
});

describe('SetPinDialog', () => {
  it('blocks submit when the entries differ', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/staff');
    const dialog = await openDialog('Ana Cruz');
    await userEvent.type(within(dialog).getByLabelText('New PIN'), '2580');
    await userEvent.type(within(dialog).getByLabelText('Confirm PIN'), '2581');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(await within(dialog).findByText("The PINs don't match.")).toBeInTheDocument();
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it('rejects non-digit or short PINs before calling', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/staff');
    const dialog = await openDialog('Ana Cruz');
    await userEvent.type(within(dialog).getByLabelText('New PIN'), '12');
    await userEvent.type(within(dialog).getByLabelText('Confirm PIN'), '12');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(await within(dialog).findByText('A PIN is 4 to 6 digits.')).toBeInTheDocument();
    expect(fake.invoke).not.toHaveBeenCalled();
  });

  it('uses masked numeric inputs', async () => {
    renderApp(<App />, setup().client, '/staff');
    const dialog = await openDialog('Ana Cruz');
    for (const label of ['New PIN', 'Confirm PIN']) {
      const input = within(dialog).getByLabelText(label);
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveAttribute('inputmode', 'numeric');
      expect(input).toHaveAttribute('autocomplete', 'off');
    }
  });

  it('maps pin_weak to a plain message', async () => {
    const fake = setup(fn({ error: 'pin_weak' }));
    renderApp(<App />, fake.client, '/staff');
    const dialog = await openDialog('Ana Cruz');
    await userEvent.type(within(dialog).getByLabelText('New PIN'), '1234');
    await userEvent.type(within(dialog).getByLabelText('Confirm PIN'), '1234');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(
      await within(dialog).findByText(
        "Choose a PIN that isn't a simple pattern like 1234 or 1111.",
      ),
    ).toBeInTheDocument();
  });

  it('maps forbidden and unknown failures', async () => {
    const fake = setup(fn({ error: 'forbidden' }, 403));
    renderApp(<App />, fake.client, '/staff');
    const dialog = await openDialog('Ana Cruz');
    await userEvent.type(within(dialog).getByLabelText('New PIN'), '2580');
    await userEvent.type(within(dialog).getByLabelText('Confirm PIN'), '2580');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(
      await within(dialog).findByText('Only the owner or an admin can set PINs.'),
    ).toBeInTheDocument();
    fake.invoke.mockImplementation((async () => ({
      data: null,
      error: { message: 'boom' },
    })) as never);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(await within(dialog).findByText("Couldn't set the PIN. Try again.")).toBeInTheDocument();
  });

  it('sends staffId and pin, then toasts and closes', async () => {
    const fake = setup(() => ({ data: { ok: true }, error: null }));
    renderApp(<App />, fake.client, '/staff');
    const dialog = await openDialog('Ben Reyes');
    await userEvent.type(within(dialog).getByLabelText('New PIN'), '2580');
    await userEvent.type(within(dialog).getByLabelText('Confirm PIN'), '2580');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set PIN' }));
    expect(await screen.findByText('PIN set for Ben Reyes')).toBeInTheDocument();
    expect(fake.invoke).toHaveBeenCalledWith('set-staff-pin', {
      body: { staffId: 'u2', pin: '2580' },
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    renderApp(<App />, setup().client, '/staff');
    await openDialog('Ana Cruz');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('StaffForm', () => {
  it('creates a staff member for all stores', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/staff/new');
    await userEvent.type(await screen.findByLabelText('Employee no.'), '003');
    await userEvent.type(screen.getByLabelText('Name'), 'Cara Dela Cruz');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'manager');
    await userEvent.click(screen.getByRole('button', { name: 'Save staff member' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('staff', {
      business_id: 'b1',
      employee_no: '003',
      name: 'Cara Dela Cruz',
      role: 'manager',
      store_ids: [],
      active: true,
    });
  });

  it('picks specific stores', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/staff/new');
    await userEvent.type(await screen.findByLabelText('Employee no.'), '004');
    await userEvent.type(screen.getByLabelText('Name'), 'Dino');
    await userEvent.click(screen.getByLabelText('All stores'));
    await userEvent.click(screen.getByLabelText('Cebu'));
    await userEvent.click(screen.getByRole('button', { name: 'Save staff member' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith(
      'staff',
      expect.objectContaining({ store_ids: ['s2'] }),
    );
  });

  it('updates an existing member', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/staff/u2');
    const name = await screen.findByLabelText('Name');
    expect(screen.getByLabelText('Cebu')).toBeChecked();
    await userEvent.clear(name);
    await userEvent.type(name, 'Ben R.');
    await userEvent.click(screen.getByRole('button', { name: 'Save staff member' }));
    await waitFor(() => expect(fake.update).toHaveBeenCalled());
    expect(fake.update).toHaveBeenCalledWith('staff', {
      employee_no: '002',
      name: 'Ben R.',
      role: 'supervisor',
      store_ids: ['s2'],
      active: false,
    });
  });

  it('shows a duplicate employee number message', async () => {
    const f = adminFake(
      { businesses: [BUSINESS], stores: STORES, staff_public: STAFF },
      {
        isPlatformAdmin: false,
        errors: { staff: 'duplicate key value violates unique constraint' },
      },
    );
    renderApp(<App />, f.client, '/staff/new');
    await userEvent.type(await screen.findByLabelText('Employee no.'), '001');
    await userEvent.type(screen.getByLabelText('Name'), 'Dup');
    await userEvent.click(screen.getByRole('button', { name: 'Save staff member' }));
    expect(await screen.findByText('Employee no. already used')).toBeInTheDocument();
  });
});
