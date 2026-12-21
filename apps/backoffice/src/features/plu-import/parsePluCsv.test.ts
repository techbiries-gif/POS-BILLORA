import { describe, expect, it } from 'vitest';
import { parsePluCsv } from './parsePluCsv';
import template from './template.csv?raw';

const H = 'code,name,price_1';
const depts = [{ code: 'FOOD' }, { code: 'Bev' }];

describe('parsePluCsv', () => {
  it('parses 120.5, "1,250.00" and ₱99 to centavos', () => {
    const r = parsePluCsv(`${H}\nA1,One,120.5\nA2,Two,"1,250.00"\nA3,Three,₱99\n`, depts);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.prices[0])).toEqual([12050, 125000, 9900]);
  });

  it('rejects -5 and 12.345 with line numbers and imports nothing', () => {
    const r = parsePluCsv(`${H}\nA1,One,10\nA2,Two,-5\nA3,Three,12.345\n`, depts);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => [e.line, e.column])).toEqual([
      [3, 'price_1'],
      [4, 'price_1'],
    ]);
  });

  it('rejects text prices', () => {
    const r = parsePluCsv(`${H}\nA1,One,abc\n`, depts);
    expect(r.errors).toHaveLength(1);
  });

  it('flags a duplicate code on the second line', () => {
    const r = parsePluCsv(`${H}\nA1,One,1\nA1,Dup,2\n`, depts);
    expect(r.errors).toEqual([{ line: 3, column: 'code', message: expect.any(String) }]);
    expect(r.rows).toEqual([]);
  });

  it('rejects unknown department, matches case-insensitively', () => {
    const bad = parsePluCsv(`code,name,department,price_1\nA1,One,NOPE,1\n`, depts);
    expect(bad.errors[0]).toMatchObject({ line: 2, column: 'department' });
    const ok = parsePluCsv(`code,name,department,price_1\nA1,One,bev,1\n`, depts);
    expect(ok.rows[0]?.departmentCode).toBe('Bev');
  });

  it('handles BOM and CRLF', () => {
    const r = parsePluCsv(
      `${String.fromCharCode(0xfeff)}${H}\r\nA1,One,1\r\nA2,Two,2\r\n\r\n`,
      depts,
    );
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
  });

  it('normalises tax class spellings', () => {
    const good = `code,name,tax_class,price_1\nA1,a,vat_exempt,1\nA2,b,E,1\nA3,c,zero_rated,1\nA4,d,V,1\nA5,e,Z,1\nA6,f,,1\n`;
    const ok = parsePluCsv(good, depts);
    expect(ok.errors).toEqual([]);
    expect(ok.rows.map((x) => x.taxClass)).toEqual([
      'vat-exempt',
      'vat-exempt',
      'zero-rated',
      'vatable',
      'zero-rated',
      'vatable',
    ]);
    const bad = parsePluCsv(`${good}A7,g,bogus,1\n`, depts);
    expect(bad.errors).toEqual([{ line: 8, column: 'tax_class', message: expect.any(String) }]);
  });

  it('parses booleans, defaults and open price', () => {
    const head = 'CODE,Name,SC_PWD_Eligible,Open_Price,price_1';
    const ok = parsePluCsv(`${head}\nA1,a,no,y,\nA2,b,,,5\n`, depts);
    expect(ok.errors).toEqual([]);
    expect(ok.rows[0]).toMatchObject({ scPwdEligible: false, openPrice: true });
    expect(ok.rows[0]?.prices).toEqual(Array(10).fill(null));
    expect(ok.rows[1]).toMatchObject({ scPwdEligible: true, openPrice: false, nameAlt: null });
    const bad = parsePluCsv(`${head}\nA1,a,maybe,,5\n`, depts);
    expect(bad.errors).toEqual([
      { line: 2, column: 'sc_pwd_eligible', message: expect.any(String) },
    ]);
  });

  it('requires price_1 unless open_price', () => {
    const r = parsePluCsv(`${H}\nA1,One,\n`, depts);
    expect(r.errors[0]).toMatchObject({ line: 2, column: 'price_1' });
  });

  it('validates code format and name', () => {
    const r = parsePluCsv(`${H}\nbad code,One,1\nA2,,1\n`, depts);
    expect(r.errors.map((e) => [e.line, e.column])).toEqual([
      [2, 'code'],
      [3, 'name'],
    ]);
  });

  it('reports header problems on line 1', () => {
    expect(parsePluCsv('code,price_1\nA,1\n', depts).errors[0]).toMatchObject({ line: 1 });
    const r = parsePluCsv('code,name,price_1,wat\nA,b,1,x\n', depts);
    expect(r.errors[0]).toMatchObject({ line: 1, column: 'wat' });
    expect(r.rows).toEqual([]);
  });

  it('handles quoted names with commas and higher price levels', () => {
    const r = parsePluCsv(`code,name,price_1,price_10\nA1,"Adobo, Chicken",1,2.5\n`, depts);
    expect(r.rows[0]?.name).toBe('Adobo, Chicken');
    expect(r.rows[0]?.prices[9]).toBe(250);
  });

  it('parses the shipped template with zero errors', () => {
    const r = parsePluCsv(template, []);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ code: '1001', name: 'Chicken Adobo' });
    expect(r.rows[0]?.prices.slice(0, 2)).toEqual([25000, 24000]);
  });
});
