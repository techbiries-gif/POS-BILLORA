import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { renderApp } from '../../test/fakeSupabase';
import { menuFake } from './menuTestkit';

const HEADER = 'code,name,price_1';
const csv = (...lines: string[]) => new File([[HEADER, ...lines].join('\n')], 'items.csv');

function setup(rpc?: Parameters<typeof menuFake>[1]) {
  const fake = menuFake({ departments: [] }, rpc);
  renderApp(<App />, fake.client, '/menu/import');
  return fake;
}

async function pick(file: File) {
  const input = await screen.findByLabelText('CSV file');
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.upload(input, file);
}

function importCalls(fake: ReturnType<typeof setup>) {
  return fake.rpc.mock.calls.filter((c) => (c as unknown[])[0] === 'import_plus');
}

describe('ImportPlus', () => {
  it('shows the error count and disables Import while errors exist', async () => {
    const fake = setup();
    await pick(csv('1,Adobo,abc', ',X,5'));
    expect(await screen.findByText('2 errors found')).toBeInTheDocument();
    expect(screen.getByText(/Line 2/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Import \d+ items?$/ })).toBeDisabled();
    expect(importCalls(fake)).toHaveLength(0);
  });

  it('imports through import_plus and reports added and updated', async () => {
    const fake = setup((fn) =>
      fn === 'import_plus'
        ? { data: { inserted: 12, updated: 3 }, error: null }
        : { data: null, error: null },
    );
    await pick(csv('1,Adobo,250', '2,Sinigang,280'));
    const button = await screen.findByRole('button', { name: 'Import 2 items' });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(await screen.findByText('12 added, 3 updated')).toBeInTheDocument();
    const [, args] = importCalls(fake)[0] as unknown as [
      string,
      { p_business: string; p_rows: unknown[] },
    ];
    expect(args.p_business).toBe('b1');
    expect(args.p_rows).toHaveLength(2);
    expect(args.p_rows[0]).toMatchObject({ code: '1', name: 'Adobo' });
  });

  it('turns a server row error into a file line', async () => {
    setup((fn) =>
      fn === 'import_plus'
        ? { data: null, error: { message: 'import_row_invalid:1:bad department' } }
        : { data: null, error: null },
    );
    await pick(csv('1,Adobo,250', '2,Sinigang,280'));
    await userEvent.click(await screen.findByRole('button', { name: 'Import 2 items' }));
    expect(await screen.findByText('Row 3: bad department')).toBeInTheDocument();
  });

  it('offers the template download', async () => {
    setup();
    const link = await screen.findByRole('link', { name: 'Download template' });
    expect(link).toHaveAttribute('download', 'plu-template.csv');
  });
});
