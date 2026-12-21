import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { isPrivateHost } from '../src/index.js';

const casesUrl = new URL(
  '../../../apps/print-helper/contract/cases/private-hosts.json',
  import.meta.url,
);
const cases = JSON.parse(readFileSync(casesUrl, 'utf8')) as { host: string; expected: boolean }[];

describe('isPrivateHost (shared case table)', () => {
  for (const c of cases) {
    it(`${JSON.stringify(c.host)} -> ${c.expected}`, () => {
      expect(isPrivateHost(c.host)).toBe(c.expected);
    });
  }

  it('refuses hosts over 253 characters', () => {
    expect(isPrivateHost(`${'a'.repeat(250)}.local`)).toBe(false);
  });

  it('accepts bracketed IPv6 link-local', () => {
    expect(isPrivateHost('[fe80::1]')).toBe(true);
  });
});

describe('SQL parity', () => {
  it('supabase/tests/025_printer_host.test.sql carries exactly the shared cases', () => {
    const sql = readFileSync(
      new URL('../../../supabase/tests/025_printer_host.test.sql', import.meta.url),
      'utf8',
    );
    const rows = [...sql.matchAll(/^ {2}\('((?:[^']|'')*)', (true|false)\)[,;]$/gm)].map((m) => ({
      host: (m[1] ?? '').replace(/''/g, "'"),
      expected: m[2] === 'true',
    }));
    expect(rows).toEqual(cases);
  });
});
