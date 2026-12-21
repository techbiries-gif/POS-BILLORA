import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { BUSINESS, menuFake } from '../menu/menuTestkit';

const STORE = {
  id: 's1',
  business_id: 'b1',
  name: 'Makati',
  address: '1 Ayala Ave',
  branch_code: '001',
  business_day_cutoff: '05:00:00',
  receipt_footer_lines: ['Thank you'],
  active: true,
};
const PRINTER = {
  id: 'p1',
  business_id: 'b1',
  store_id: 's1',
  name: 'Kitchen',
  host: '192.168.1.50',
  port: 9100,
  width: 48,
  active: true,
};
const TILL = {
  id: 't1',
  business_id: 'b1',
  store_id: 's1',
  name: 'Till 1',
  min: '12345678',
  machine_serial_no: 'SN1',
  ptu_no: 'PTU1',
  ptu_issued_on: '2026-01-02',
  invoice_serial_width: 10,
  receipt_printer_id: 'p1',
  active: true,
  status: 'active',
  retired_by: null,
};
const HUB = {
  id: 'h1',
  business_id: 'b1',
  store_id: 's1',
  auth_user_id: 'au1',
  hostname: 'h-abc.hub.example.ph',
  lan_ip: '192.168.1.10',
  last_seen_at: '2026-12-05T01:00:00Z',
  revoked_at: null,
};

type Reply = { data: unknown; error: { message: string } | null };

function setup(
  tables: Record<string, Record<string, unknown>[]> = {},
  opts: { rpc?: (fn: string, args: unknown) => Reply; invoke?: () => Reply } = {},
) {
  const fake = menuFake(
    { stores: [STORE], printers: [PRINTER], tills: [TILL], hubs: [], ...tables },
    opts.rpc,
  );
  if (opts.invoke) {
    const invoke = opts.invoke;
    fake.invoke.mockImplementation((async () => invoke()) as never);
  }
  return fake;
}

/** Makes inserts/updates on one table fail while reads still work. */
function failWrites(client: SupabaseClient, table: string, error: { message: string }) {
  const original = client.from.bind(client);
  (client as unknown as { from: unknown }).from = (t: string) => {
    const b = original(t) as unknown as Record<
      string,
      (...a: unknown[]) => Record<string, unknown>
    >;
    if (t !== table) return b;
    for (const op of ['insert', 'update'] as const) {
      const fn = b[op] as (...a: unknown[]) => Record<string, unknown>;
      b[op] = (...a: unknown[]) => {
        const r = fn(...a);
        r.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
          Promise.resolve({ data: null, error }).then(res, rej);
        return r;
      };
    }
    return b;
  };
}

describe('StoreList', () => {
  it('lists stores with their printers, tills and hub', async () => {
    renderApp(<App />, setup({ hubs: [HUB] }).client, '/stores');
    expect(await screen.findByRole('heading', { name: 'Makati' })).toBeInTheDocument();
    const till = (await screen.findByText('Till 1')).closest('tr') as HTMLElement;
    expect(within(till).getByText('Kitchen')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.50:9100')).toBeInTheDocument();
    expect(screen.getByText('https://h-abc.hub.example.ph')).toBeInTheDocument();
    expect(screen.getByText('192.168.1.10')).toBeInTheDocument();
  });

  it('shows Code active until for a till with an unexpired code', async () => {
    const expires = new Date(Date.now() + 3_600_000).toISOString();
    const fake = setup({
      till_pairing_status: [{ till_id: 't1', business_id: 'b1', expires_at: expires }],
    });
    renderApp(<App />, fake.client, '/stores');
    expect(await screen.findByText(/Code active until/)).toBeInTheDocument();
  });
});

describe('StoreForm', () => {
  it('saves the default cut-off as 05:00 and the footer lines', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Cebu');
    await userEvent.type(screen.getByLabelText('Address'), '5 Colon St');
    await userEvent.type(screen.getByLabelText('Branch code'), '002');
    expect(screen.getByLabelText('Business-day cut-off')).toHaveValue('05:00');
    expect(
      screen.getByText('Sales before this time belong to the previous business day'),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Receipt footer lines'), 'Line A{enter}Line B');
    await userEvent.click(screen.getByRole('button', { name: 'Save store' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('stores', {
      business_id: 'b1',
      name: 'Cebu',
      address: '5 Colon St',
      branch_code: '002',
      business_day_cutoff: '05:00',
      receipt_footer_lines: ['Line A', 'Line B'],
      active: true,
    });
  });

  it('sends an existing HH:MM:SS cut-off back as HH:MM', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1');
    await userEvent.click(await screen.findByRole('button', { name: 'Save store' }));
    await waitFor(() => expect(fake.update).toHaveBeenCalled());
    expect(fake.update).toHaveBeenCalledWith(
      'stores',
      expect.objectContaining({ business_day_cutoff: '05:00' }),
    );
  });

  it('validates the branch code and maps duplicates', async () => {
    const fake = setup();
    failWrites(fake.client, 'stores', { message: 'duplicate key value', code: '23505' } as never);
    renderApp(<App />, fake.client, '/stores/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Cebu');
    await userEvent.click(screen.getByRole('button', { name: 'Save store' }));
    expect(await screen.findByText('Address is required')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Address'), '5 Colon St');
    await userEvent.type(screen.getByLabelText('Branch code'), '1');
    await userEvent.click(screen.getByRole('button', { name: 'Save store' }));
    expect(await screen.findByText('Branch code must be 3 to 5 digits')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Branch code'), '23');
    await userEvent.click(screen.getByRole('button', { name: 'Save store' }));
    expect(await screen.findByText('Branch code already used')).toBeInTheDocument();
  });
});

describe('PrinterForm', () => {
  it('offers only 42 or 48 columns and defaults to port 9100', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1/printers/new');
    const width = await screen.findByLabelText('Paper width');
    expect(
      within(width)
        .getAllByRole('option')
        .map((o) => (o as HTMLOptionElement).value),
    ).toEqual(['48', '42']);
    expect(screen.getByLabelText('Port')).toHaveValue('9100');
    await userEvent.type(screen.getByLabelText('Name'), 'Bar');
    await userEvent.type(screen.getByLabelText('Printer address'), '192.168.1.60');
    await userEvent.selectOptions(width, '42');
    await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('printers', {
      business_id: 'b1',
      store_id: 's1',
      name: 'Bar',
      host: '192.168.1.60',
      port: 9100,
      width: 42,
      active: true,
    });
  });

  it('rejects an out-of-range port', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1/printers/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Bar');
    await userEvent.type(screen.getByLabelText('Printer address'), '192.168.1.60');
    await userEvent.clear(screen.getByLabelText('Port'));
    await userEvent.type(screen.getByLabelText('Port'), '70000');
    await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
    expect(await screen.findByText('Port must be between 1 and 65535')).toBeInTheDocument();
    expect(fake.insert).not.toHaveBeenCalled();
  });
});

describe('PrinterForm host rule', () => {
  const REASON = /print helper on the till can only reach printers on the same local network/;

  it.each(['8.8.8.8', 'localhost', '127.0.0.1', 'printer.example.com', '192.168.1', '172.32.0.1'])(
    'refuses %s with the reason and does not save',
    async (host) => {
      const fake = setup();
      renderApp(<App />, fake.client, '/stores/s1/printers/new');
      await userEvent.type(await screen.findByLabelText('Name'), 'Bar');
      await userEvent.type(screen.getByLabelText('Printer address'), host);
      await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
      expect(await screen.findByText(REASON)).toBeInTheDocument();
      expect(fake.insert).not.toHaveBeenCalled();
    },
  );

  it.each(['10.0.0.5', '172.16.4.2', 'Printer-1.LOCAL', 'fe80::1'])('accepts %s', async (host) => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1/printers/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Bar');
    await userEvent.type(screen.getByLabelText('Printer address'), host);
    await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
  });

  it('refuses a public host when editing too', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1/printers/p1');
    const host = await screen.findByLabelText('Printer address');
    await userEvent.clear(host);
    await userEvent.type(host, '1.1.1.1');
    await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
    expect(await screen.findByText(REASON)).toBeInTheDocument();
    expect(fake.insert).not.toHaveBeenCalled();
  });

  it('shows the same message when the database refuses the host', async () => {
    const fake = setup();
    failWrites(fake.client, 'printers', { message: 'printer_host_not_private' });
    renderApp(<App />, fake.client, '/stores/s1/printers/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Bar');
    await userEvent.type(screen.getByLabelText('Printer address'), '192.168.1.60');
    await userEvent.click(screen.getByRole('button', { name: 'Save printer' }));
    expect(await screen.findByText(REASON)).toBeInTheDocument();
  });
});

describe('TillForm', () => {
  async function submitEdit(fake: ReturnType<typeof setup>) {
    renderApp(<App />, fake.client, '/stores/s1/tills/t1');
    await userEvent.click(await screen.findByRole('button', { name: 'Save till' }));
  }

  it('renders the locked-registration message', async () => {
    const fake = setup();
    failWrites(fake.client, 'tills', { message: 'till_registration_locked' });
    await submitEdit(fake);
    expect(
      await screen.findByText(
        "This till has issued invoices, so its MIN and serial can't change. Register a new till instead.",
      ),
    ).toBeInTheDocument();
  });

  it('maps a duplicate MIN', async () => {
    const fake = setup();
    failWrites(fake.client, 'tills', { message: 'duplicate key', code: '23505' } as never);
    await submitEdit(fake);
    expect(await screen.findByText('MIN already registered')).toBeInTheDocument();
  });

  it('requires an invoice width of at least 6 and sends the till fields', async () => {
    const fake = setup();
    renderApp(<App />, fake.client, '/stores/s1/tills/new');
    await userEvent.type(await screen.findByLabelText('Name'), 'Till 2');
    await userEvent.type(screen.getByLabelText('MIN'), '99');
    await userEvent.type(screen.getByLabelText('Machine serial no.'), 'SN2');
    await userEvent.type(screen.getByLabelText('PTU no.'), 'PTU2');
    await userEvent.clear(screen.getByLabelText('Invoice number width'));
    await userEvent.type(screen.getByLabelText('Invoice number width'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Save till' }));
    expect(await screen.findByText('Invoice number width must be 6 or more')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Invoice number width'));
    await userEvent.type(screen.getByLabelText('Invoice number width'), '8');
    await userEvent.selectOptions(screen.getByLabelText('Receipt printer'), 'p1');
    await userEvent.click(screen.getByRole('button', { name: 'Save till' }));
    await waitFor(() => expect(fake.insert).toHaveBeenCalled());
    expect(fake.insert).toHaveBeenCalledWith('tills', {
      business_id: 'b1',
      store_id: 's1',
      name: 'Till 2',
      min: '99',
      machine_serial_no: 'SN2',
      ptu_no: 'PTU2',
      ptu_issued_on: null,
      invoice_serial_width: 8,
      receipt_printer_id: 'p1',
    });
  });
});

describe('PairDeviceDialog', () => {
  it('shows the code once and clears it on close', async () => {
    const codes = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];
    const fake = setup(
      { hubs: [HUB] },
      {
        rpc: (fn) =>
          fn === 'issue_till_pairing_code'
            ? { data: codes.shift() ?? null, error: null }
            : { data: null, error: null },
      },
    );
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Pair a device to Till 1' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('AAAAA-BBBBB')).toBeInTheDocument();
    expect(within(dialog).getByText(/Expires/)).toBeInTheDocument();
    expect(
      within(dialog).getByText('https://h-abc.hub.example.ph', { exact: false }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/on the device and enter this code/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(/To replace a broken or lost device, retire the till/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/A code can't move a till that is still in use to another device/),
    ).toBeInTheDocument();
    expect(fake.rpc).toHaveBeenCalledWith('issue_till_pairing_code', { p_till: 't1' });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('AAAAA-BBBBB')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pair a device to Till 1' }));
    const again = await screen.findByRole('dialog');
    expect(within(again).getByText('CCCCC-DDDDD')).toBeInTheDocument();
    expect(screen.queryByText('AAAAA-BBBBB')).not.toBeInTheDocument();
  });

  it('falls back to generic text without a hub, and maps till_inactive', async () => {
    let n = 0;
    const fake = setup(
      {},
      {
        rpc: (fn) =>
          fn !== 'issue_till_pairing_code'
            ? { data: null, error: null }
            : n++ === 0
              ? { data: 'AAAAA-BBBBB', error: null }
              : { data: null, error: { message: 'till_inactive' } },
      },
    );
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Pair a device to Till 1' }));
    expect(
      await screen.findByText('Open the hub address on the device and enter this code.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pair a device to Till 1' }));
    expect(
      await screen.findByText("This till has been retired, so it can't be paired."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('HubPanel', () => {
  it('offers Set up hub when there is no hub and shows the pair command once', async () => {
    const fake = setup(
      {},
      {
        invoke: () => ({
          data: { claimCode: 'CLAIM-1', hostname: 'h-new.hub.example.ph' },
          error: null,
        }),
      },
    );
    renderApp(<App />, fake.client, '/stores');
    expect(screen.queryByRole('button', { name: /Revoke hub for/ })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Set up hub for Makati' }));
    const dialog = await screen.findByRole('dialog');
    expect(fake.invoke).toHaveBeenCalledWith('hub-credential', {
      body: { action: 'issue-claim-code', storeId: 's1' },
    });
    expect(within(dialog).getByText('CLAIM-1')).toBeInTheDocument();
    expect(within(dialog).getByText('pos-hub pair CLAIM-1')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('CLAIM-1')).not.toBeInTheDocument();
  });

  it('shows the restore command when replacing a hub', async () => {
    const fake = setup(
      { hubs: [HUB] },
      {
        invoke: () => ({
          data: { claimCode: 'CLAIM-2', hostname: 'h-abc.hub.example.ph' },
          error: null,
        }),
      },
    );
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Replace hub for Makati' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('pos-hub restore CLAIM-2')).toBeInTheDocument();
  });

  it('maps forbidden to a plain message', async () => {
    const fake = setup(
      {},
      {
        invoke: () => ({
          data: null,
          error: {
            message: 'non-2xx',
            context: new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }),
          } as never,
        }),
      },
    );
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Set up hub for Makati' }));
    expect(
      await screen.findByText('Only the owner or an admin can manage the hub.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('revokes only after typing the store name or REVOKE', async () => {
    const fake = setup({ hubs: [HUB] }, { invoke: () => ({ data: { ok: true }, error: null }) });
    renderApp(<App />, fake.client, '/stores');
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke hub for Makati' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Revoke hub' });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Confirmation'), 'nope');
    expect(confirm).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText('Confirmation'));
    await userEvent.type(within(dialog).getByLabelText('Confirmation'), 'Makati');
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(fake.invoke).toHaveBeenCalledWith('hub-credential', {
        body: { action: 'revoke', storeId: 's1' },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('never selects the claim code hash', async () => {
    const fake = setup({ hubs: [HUB] });
    renderApp(<App />, fake.client, '/stores');
    await screen.findByText('Till 1');
    const hubSelect = fake.select.mock.calls.find((c) => c[0] === 'hubs');
    expect(hubSelect?.[1]).not.toContain('claim_code_hash');
    expect(BUSINESS.id).toBe('b1');
  });
});
