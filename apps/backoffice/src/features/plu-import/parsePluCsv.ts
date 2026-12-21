import Papa from 'papaparse';
import { parsePesos } from '@pos-base/core';
import type { Centavos, TaxClass } from '@pos-base/core';

export interface PluImportRow {
  code: string;
  name: string;
  nameAlt: string | null;
  departmentCode: string | null;
  taxClass: TaxClass;
  scPwdEligible: boolean;
  openPrice: boolean;
  /** Length 10; index 0 = price level 1. */
  prices: Array<Centavos | null>;
}

export interface PluCsvError {
  line: number;
  column: string;
  message: string;
}

const PRICE_COLUMNS = Array.from({ length: 10 }, (_, i) => `price_${String(i + 1)}`);
const KNOWN = new Set([
  'code',
  'name',
  'name_alt',
  'department',
  'tax_class',
  'sc_pwd_eligible',
  'open_price',
  ...PRICE_COLUMNS,
]);
const CODE_RE = /^[0-9A-Za-z-]{1,20}$/;

const TAX: Record<string, TaxClass> = {
  vatable: 'vatable',
  v: 'vatable',
  'vat-exempt': 'vat-exempt',
  vat_exempt: 'vat-exempt',
  e: 'vat-exempt',
  'zero-rated': 'zero-rated',
  zero_rated: 'zero-rated',
  z: 'zero-rated',
};

const parseBool = (s: string): boolean | undefined => {
  const v = s.trim().toLowerCase();
  if (['y', 'yes', 'true', '1'].includes(v)) return true;
  if (['n', 'no', 'false', '0', ''].includes(v)) return false;
  return undefined;
};

const isBlank = (rec: string[]): boolean => rec.every((c) => c.trim() === '');

/**
 * Parses a PLU import CSV. Line numbers are 1-based file lines (header = 1).
 * If any error is found, no rows are returned: nothing is imported.
 */
export function parsePluCsv(
  text: string,
  departments: { code: string }[],
): { rows: PluImportRow[]; errors: PluCsvError[] } {
  const errors: PluCsvError[] = [];
  const rows: PluImportRow[] = [];
  const records = Papa.parse<string[]>(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, {
    skipEmptyLines: false,
  }).data;
  // Drop blank trailing lines (keeps line numbers of earlier records intact).
  while (records.length > 0 && isBlank(records[records.length - 1] ?? [])) records.pop();

  const headerRec = records[0];
  if (!headerRec) {
    return { rows: [], errors: [{ line: 1, column: 'header', message: 'File is empty' }] };
  }
  const header = headerRec.map((h) => h.trim().toLowerCase());
  for (const h of header) {
    if (!KNOWN.has(h)) errors.push({ line: 1, column: h, message: `Unknown column "${h}"` });
  }
  for (const req of ['code', 'name', 'price_1']) {
    if (!header.includes(req)) {
      errors.push({ line: 1, column: req, message: `Missing required column "${req}"` });
    }
  }
  if (errors.length > 0) return { rows: [], errors };

  const deptByLower = new Map(departments.map((d) => [d.code.toLowerCase(), d.code]));
  const seen = new Set<string>();

  for (let i = 1; i < records.length; i++) {
    const rec = records[i] ?? [];
    const line = i + 1;
    if (isBlank(rec)) continue;
    const get = (col: string): string => {
      const idx = header.indexOf(col);
      return idx < 0 ? '' : (rec[idx] ?? '').trim();
    };
    const fail = (column: string, message: string): void => {
      errors.push({ line, column, message });
    };

    const code = get('code');
    if (!CODE_RE.test(code)) {
      fail('code', 'Code must be 1-20 letters, digits or dashes');
    } else if (seen.has(code.toLowerCase())) {
      fail('code', `Duplicate code "${code}"`);
    } else {
      seen.add(code.toLowerCase());
    }

    const name = get('name');
    if (name === '') fail('name', 'Name is required');

    let departmentCode: string | null = null;
    const dept = get('department');
    if (dept !== '') {
      const match = deptByLower.get(dept.toLowerCase());
      if (match === undefined) fail('department', `Unknown department "${dept}"`);
      else departmentCode = match;
    }

    let taxClass: TaxClass = 'vatable';
    const tax = get('tax_class');
    if (tax !== '') {
      const t = TAX[tax.toLowerCase()];
      if (t === undefined) fail('tax_class', `Unknown tax class "${tax}"`);
      else taxClass = t;
    }

    let scPwdEligible = true;
    const sc = get('sc_pwd_eligible');
    if (sc !== '') {
      const b = parseBool(sc);
      if (b === undefined) fail('sc_pwd_eligible', `Not a yes/no value: "${sc}"`);
      else scPwdEligible = b;
    }

    let openPrice = false;
    const op = get('open_price');
    const opb = parseBool(op);
    if (opb === undefined) fail('open_price', `Not a yes/no value: "${op}"`);
    else openPrice = opb;

    const prices: Array<Centavos | null> = [];
    for (const col of PRICE_COLUMNS) {
      const raw = get(col);
      if (raw === '') {
        prices.push(null);
        if (col === 'price_1' && !openPrice) fail(col, 'price_1 is required unless open_price');
        continue;
      }
      try {
        prices.push(parsePesos(raw));
      } catch {
        prices.push(null);
        fail(col, `Invalid price "${raw}"`);
      }
    }

    const nameAlt = get('name_alt');
    rows.push({
      code,
      name,
      nameAlt: nameAlt === '' ? null : nameAlt,
      departmentCode,
      taxClass,
      scPwdEligible,
      openPrice,
      prices,
    });
  }

  return errors.length > 0 ? { rows: [], errors } : { rows, errors };
}
