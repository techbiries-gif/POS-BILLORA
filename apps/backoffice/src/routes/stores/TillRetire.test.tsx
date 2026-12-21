import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { adminFake } from '../admin/adminTestkit';
import { BUSINESS } from '../menu/menuTestkit';

type Row = Record<string, unknown>;
type Reply = { data: unknown; error: { message: string } | null };

const STORE = {
  id: 's1',
  business_id: 'b1',
  name: 'Makati',
  address: '1 Ayala Ave',
  branch_code: '001',
  business_day_cutoff: '05:00:00',
  receipt_footer_lines: [],
  active: true,
};

const till = (id: string, name: string, extra: Row = {}): Row => ({
  id,
  business_id: 'b1',
  store_id: 's1',
  name,
  min: `MIN-${id}`,
  machine_serial_no: `SN-${id}`,
  ptu_no: 'PTU1',
  ptu_issued_on: null,
  invoice_serial_width: 10,
  receipt_printer_id: null,
  active: true,
  status: 'active',
  retired_by: null,
  ...extra,
});

const overview = (till_id: string, name: string, extra: Row = {}): Row => ({
  till_id,
  name,
  status: 'active',
  retiring_since: null,
  retired_at: null,
  retired_by: null,
  cloud_contiguous_seq: 10,
  hub_contiguous_seq: 10,
  reported_head_seq: 10,
  unsent_sales: 0,
  last_seen_at: '2026-12-10T04:00:00Z',
  sealed: false,
  waiting_records: 0,
  can_finish_unused: false,
  ...extra,
});

function setup(opts: {
  admin?: boolean;
  role?: 'owner' | 'admin';
  tills: Row[];
  overview?: Row[];
  failWith?: string;
}) {
  const rpc = (fn: string): Reply => {
    if (fn === 'till_sync_overview') return { data: opts.overview ?? [], error: null };
    if (opts.failWith) return { data: null, error: { message: opts.failWith } };
    return { data: null, error: null };
  };
  return adminFake(
    { businesses: [BUSINESS], stores: [STORE], printers: [], tills: opts.tills, hubs: [] },
    { isPlatformAdmin: opts.admin ?? false, role: opts.role ?? 'owner', rpc },
  );
}

const row = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement;

describe('till status in the devices panel', () => {
  it('shows Active, Retiring (with what it waits for) and Retired', async () => {
    const fake = setup({
      tills: [
        till('t1', 'Till 1'),
        till('t2', 'Till 2', { status: 'retiring' }),
        till('t3', 'Till 3', { status: 'retiring' }),
        till('t4', 'Till 4', { status: 'retired', active: false, retired_by: 'till' }),
        till('t5', 'Till 5', { status: 'retired', active: false, retired_by: 'override' }),
      ],
      overview: [
        overview('t2', 'Till 2', { status: 'retiring', unsent_sales: 2, waiting_records: 6 }),
        overview('t3', 'Till 3', { status: 'retiring', unsent_sales: 0, waiting_records: 4 }),
      ],
    });
    renderApp(<App />, fake.client, '/stores');
    expect(within(await row('Till 1')).getByText('Active')).toBeInTheDocument();
    const t2 = await row('Till 2');
    expect(await within(t2).findByText(/waiting for 2 sales/)).toBeInTheDocument();
    expect(within(t2).getByText('Retiring')).toBeInTheDocument();
    expect(within(await row('Till 3')).getByText(/waiting for 4 records/)).toBeInTheDocument();
    expect(within(await row('Till 4')).getByText('Retired')).toBeInTheDocument();
    expect(within(await row('Till 5')).getByText(/closed by support/)).toBeInTheDocument();
  });

  it('does not offer a pairing code for a retired till, but does for a retiring one', async () => {
    const fake = setup({
      tills: [
        till('t2', 'Till 2', { status: 'retiring' }),
        till('t4', 'Till 4', { status: 'retired', active: false, retired_by: 'till' }),
      ],
    });
    renderApp(<App />, fake.client, '/stores');
    expect(
      await screen.findByRole('button', { name: 'Pair a device to Till 2' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pair a device to Till 4' })).toBeNull();
  });

  it('no longer has a way to flip active on a till', async () => {
    const fake = setup({ tills: [till('t1', 'Till 1')] });
    renderApp(<App />, fake.client, '/stores/s1/tills/t1');
    await screen.findByRole('button', { name: 'Save till' });
    expect(screen.queryByLabelText('Active')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save till' }));
    await waitFor(() => expect(fake.update).toHaveBeenCalled());
    const payload = fake.update.mock.calls.find((c) => c[0] === 'tills')?.[1] as Row;
    expect(payload).toBeDefined();
    expect('active' in payload).toBe(false);
    expect('status' in payload).toBe(false);
  });
});

describe('Remove till', () => {
  it('shows the last-seen time in Manila time, whatever the browser zone', async () => {
    const fake = setup({
      tills: [till('t1', 'Till 1')],
      overview: [overview('t1', 'Till 1', { unsent_sales: 3, waiting_records: 12 })],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/last seen 2026-12-10 12:00\)/)).toBeInTheDocument();
  });

  it('shows the counts from the overview and retires on confirm', async () => {
    const fake = setup({
      tills: [till('t1', 'Till 1')],
      overview: [overview('t1', 'Till 1', { unsent_sales: 3, waiting_records: 12 })],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/3 sales on this till have not reached the hub yet \(last seen /),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('12 records are not yet in the cloud.')).toBeInTheDocument();
    expect(within(dialog).getByText(/stop taking new sales/)).toBeInTheDocument();
    expect(within(dialog).getByText(/re-paired to send its sales/)).toBeInTheDocument();
    expect(within(dialog).getByText(/retires by itself/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove till' }));
    await within(document.body).findByText('Makati');
    expect(fake.rpc).toHaveBeenCalledWith('retire_till', { p_till: 't1' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says so when everything has arrived', async () => {
    const fake = setup({ tills: [till('t1', 'Till 1')], overview: [overview('t1', 'Till 1')] });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('Everything this till recorded has reached the cloud.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/No sales on this till are waiting/)).toBeInTheDocument();
  });

  it('says so when the hub has never seen the till', async () => {
    const fake = setup({
      tills: [till('t1', 'Till 1')],
      overview: [
        overview('t1', 'Till 1', {
          last_seen_at: null,
          unsent_sales: null,
          reported_head_seq: null,
          hub_contiguous_seq: null,
        }),
      ],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    expect(await screen.findByText('This till has not been seen by the hub.')).toBeInTheDocument();
  });

  it('says so when the till was seen but has not reported its unsent sales', async () => {
    const fake = setup({
      tills: [till('t1', 'Till 1')],
      overview: [overview('t1', 'Till 1', { unsent_sales: null })],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    expect(
      await screen.findByText(/This till has not yet reported its unsent sales/),
    ).toBeInTheDocument();
  });

  it('cancel leaves the till alone', async () => {
    const fake = setup({ tills: [till('t1', 'Till 1')] });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fake.rpc).not.toHaveBeenCalledWith('retire_till', expect.anything());
  });

  it('shows a plain message when the database refuses', async () => {
    const fake = setup({ tills: [till('t1', 'Till 1')], failWith: 'not_authorized' });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove till Till 1' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove till' }));
    expect(
      await within(dialog).findByText('Only the owner or an admin can remove a till.'),
    ).toBeInTheDocument();
  });
});

describe('Keep till', () => {
  it('puts a retiring till back to active', async () => {
    const fake = setup({ tills: [till('t2', 'Till 2', { status: 'retiring' })] });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Keep till Till 2' }));
    await screen.findByText('Till 2');
    expect(fake.rpc).toHaveBeenCalledWith('cancel_till_retire', { p_till: 't2' });
  });

  it('is not offered once the till has sealed its journal, and says why on failure', async () => {
    const sealed = setup({
      tills: [till('t2', 'Till 2', { status: 'retiring' })],
      overview: [
        overview('t2', 'Till 2', { status: 'retiring', sealed: true, waiting_records: 2 }),
      ],
    });
    renderApp(<App />, sealed.client, '/stores');
    await screen.findByRole('button', { name: 'Pair a device to Till 2' });
    await screen.findByText(/waiting for 2 records/);
    expect(screen.queryByRole('button', { name: 'Keep till Till 2' })).toBeNull();
  });

  it('maps till_sealed (Keep till just as the till seals) to a plain message', async () => {
    const fake = setup({
      tills: [till('t2', 'Till 2', { status: 'retiring' })],
      failWith: 'till_sealed',
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Keep till Till 2' }));
    expect(
      await screen.findByText(
        "This till has already finished retiring and can't be kept. Set up a new till instead.",
      ),
    ).toBeInTheDocument();
  });
});

describe('support actions (platform admin only)', () => {
  it('hides Force retire and Reopen from owners', async () => {
    const fake = setup({
      tills: [
        till('t2', 'Till 2', { status: 'retiring' }),
        till('t5', 'Till 5', { status: 'retired', active: false, retired_by: 'override' }),
      ],
    });
    renderApp(<App />, fake.client, '/stores');
    await screen.findByText('Till 5');
    expect(screen.queryByRole('button', { name: /Force retire/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reopen/ })).toBeNull();
  });

  it('force retire needs a reason of at least 10 characters', async () => {
    const fake = setup({ admin: true, tills: [till('t2', 'Till 2', { status: 'retiring' })] });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Force retire Till 2' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/refused by the hub/)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'too short');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Force retire' }));
    expect(
      await within(dialog).findByText('Give a reason of at least 10 characters.'),
    ).toBeInTheDocument();
    expect(fake.rpc).not.toHaveBeenCalledWith('support_force_retire_till', expect.anything());
    await userEvent.clear(within(dialog).getByLabelText('Reason'));
    await userEvent.type(within(dialog).getByLabelText('Reason'), '  Till stolen on 9 Dec  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Force retire' }));
    await screen.findByText('Till 2');
    expect(fake.rpc).toHaveBeenCalledWith('support_force_retire_till', {
      p_till: 't2',
      p_reason: 'Till stolen on 9 Dec',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reopens a till retired by override, with a reason', async () => {
    const fake = setup({
      admin: true,
      tills: [till('t5', 'Till 5', { status: 'retired', active: false, retired_by: 'override' })],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Reopen Till 5' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reopen' }));
    expect(await within(dialog).findByText(/at least 10 characters/)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Till found in the back room');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reopen' }));
    await screen.findByText('Till 5');
    expect(fake.rpc).toHaveBeenCalledWith('support_reopen_till', {
      p_till: 't5',
      p_reason: 'Till found in the back room',
    });
  });

  it('does not offer Reopen for a till that retired itself', async () => {
    const fake = setup({
      admin: true,
      tills: [till('t4', 'Till 4', { status: 'retired', active: false, retired_by: 'till' })],
    });
    renderApp(<App />, fake.client, '/stores');
    await screen.findByText('Till 4');
    expect(screen.queryByRole('button', { name: /Reopen/ })).toBeNull();
  });
});

describe('Finish retiring (owner, till never used)', () => {
  const unused = () =>
    setup({
      tills: [till('t2', 'Till 2', { status: 'retiring' })],
      overview: [
        overview('t2', 'Till 2', {
          status: 'retiring',
          last_seen_at: null,
          unsent_sales: null,
          reported_head_seq: null,
          hub_contiguous_seq: null,
          cloud_contiguous_seq: 0,
          can_finish_unused: true,
        }),
      ],
    });

  it('is offered to the owner when the database says the till is unused, and finishes on confirm', async () => {
    const fake = unused();
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Finish retiring Till 2' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Finish retiring' }));
    await waitFor(() =>
      expect(fake.rpc).toHaveBeenCalledWith('owner_finish_unused_till_retire', { p_till: 't2' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('is not offered when the till has records or was paired (can_finish_unused is false)', async () => {
    const fake = setup({
      tills: [till('t2', 'Till 2', { status: 'retiring' })],
      overview: [overview('t2', 'Till 2', { status: 'retiring', can_finish_unused: false })],
    });
    renderApp(<App />, fake.client, '/stores');
    await screen.findByRole('button', { name: 'Keep till Till 2' });
    expect(screen.queryByRole('button', { name: /Finish retiring/ })).toBeNull();
  });

  it('is not offered for an active or retired till', async () => {
    const fake = setup({
      tills: [
        till('t1', 'Till 1'),
        till('t4', 'Till 4', { status: 'retired', active: false, retired_by: 'owner' }),
      ],
      overview: [
        overview('t1', 'Till 1', { can_finish_unused: true }),
        overview('t4', 'Till 4', { status: 'retired', can_finish_unused: true }),
      ],
    });
    renderApp(<App />, fake.client, '/stores');
    expect(within(await row('Till 4')).getByText(/finished by the owner/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Finish retiring/ })).toBeNull();
  });

  it('is hidden from an admin who is not the owner, and from a platform admin', async () => {
    for (const opts of [{ role: 'admin' as const }, { admin: true }]) {
      const fake = setup({
        ...opts,
        tills: [till('t2', 'Till 2', { status: 'retiring' })],
        overview: [overview('t2', 'Till 2', { status: 'retiring', can_finish_unused: true })],
      });
      const { unmount } = renderApp(<App />, fake.client, '/stores');
      await screen.findByRole('button', { name: 'Keep till Till 2' });
      expect(screen.queryByRole('button', { name: /Finish retiring/ })).toBeNull();
      unmount();
    }
  });

  it.each([
    ['till_has_records', /has sent records/],
    ['till_was_paired', /was set up with a device/],
    ['till_not_retiring', /not being removed/],
    ['not_authorized', /Only the owner or an admin can remove a till/],
  ])('maps %s to a plain message', async (failWith, text) => {
    const fake = setup({
      failWith,
      tills: [till('t2', 'Till 2', { status: 'retiring' })],
      overview: [overview('t2', 'Till 2', { status: 'retiring', can_finish_unused: true })],
    });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Finish retiring Till 2' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Finish retiring' }));
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
  });
});
