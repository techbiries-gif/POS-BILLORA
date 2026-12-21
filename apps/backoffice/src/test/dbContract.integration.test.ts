// Runs the back office's data calls against the REAL migrated schema, as `authenticated` users
// (an owner and a platform admin), the way PostgREST would: same tables, columns, payload keys,
// named RPC arguments, and the same row-level security and column grants. Skipped without a
// local PostgreSQL (CI and `pnpm db:test` machines have one). The static half of this guard is
// the `Database`-typed Supabase client (lib/supabase.ts); this test covers what types cannot:
// grants, RLS, constraints, and the generic helpers' column lists.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type TestDb, createTestDb, postgresAvailable } from '../../../../scripts/db-test/lib.mjs';
import { COLUMNS as BUSINESS_COLUMNS } from '../routes/business/BusinessSetup';
import { MENU_COLUMNS } from '../routes/menu/menuData';
import { PLU_COLUMNS } from '../routes/menu/PluEditor';
import { STAFF_COLUMNS } from '../routes/staff/staffData';
import {
  HUB_COLUMNS,
  PRINTER_COLUMNS,
  STORE_COLUMNS,
  TILL_COLUMNS,
} from '../routes/stores/storesData';

const ID = {
  owner: '00000000-0000-4000-8000-0000000000a1',
  admin: '00000000-0000-4000-8000-0000000000a2',
  business: '00000000-0000-4000-8000-0000000000b1',
  store: '00000000-0000-4000-8000-0000000000c1',
  printer: '00000000-0000-4000-8000-0000000000d1',
  till: '00000000-0000-4000-8000-0000000000e1',
  staff: '00000000-0000-4000-8000-0000000000f1',
};

/** Runs SQL as a signed-in back-office user (PostgREST sets these two things per request). */
const asUser = (uid: string, sql: string) => `
  select set_config('request.jwt.claims',
    '${JSON.stringify({ sub: uid, role: 'authenticated', app_metadata: {} })}', false);
  set role authenticated;
  ${sql}
  reset role;`;

const SEED = `
  insert into auth.users (id, email) values ('${ID.owner}', 'owner@x'), ('${ID.admin}', 'admin@x');
  insert into public.platform_admins (user_id) values ('${ID.admin}');
  insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
    values ('${ID.business}', 'Biz', '123456789', 'Addr', true);
  insert into public.memberships (business_id, user_id, role) values ('${ID.business}', '${ID.owner}', 'owner');
  insert into public.tax_settings (business_id) values ('${ID.business}');`;

describe.skipIf(!postgresAvailable())('back office data calls vs the real database', () => {
  let db: TestDb;
  beforeAll(() => {
    db = createTestDb();
    db.sql(SEED);
  });
  afterAll(() => db?.drop());

  it('reads every column list the generic helpers select, as an owner', () => {
    const reads: [string, string][] = [
      ['businesses', BUSINESS_COLUMNS],
      ['stores', STORE_COLUMNS],
      ['printers', PRINTER_COLUMNS],
      ['tills', TILL_COLUMNS],
      ['hubs', HUB_COLUMNS],
      ['staff_public', STAFF_COLUMNS],
      ['plus', PLU_COLUMNS],
      ['till_pairing_status', 'till_id, expires_at'],
      ...Object.entries(MENU_COLUMNS),
    ];
    for (const [table, columns] of reads) {
      expect(
        () => db.sql(asUser(ID.owner, `select ${columns} from public.${table};`)),
        table,
      ).not.toThrow();
    }
  });

  it('owner: stores, printers, tills, pairing code', () => {
    db.sql(
      asUser(
        ID.owner,
        `insert into public.stores (business_id, name, address, branch_code, business_day_cutoff, receipt_footer_lines, active)
           values ('${ID.business}', 'S1', '1 Ayala', '00001', '05:00', array['Thank you'], true);
         select 1;`,
      ),
    );
    const storeId = db
      .sql(`select id from public.stores where business_id = '${ID.business}';`)
      .trim();
    db.sql(
      asUser(
        ID.owner,
        `update public.stores set name = 'S1b', address = '2 Ayala', branch_code = '00001',
           business_day_cutoff = '04:30', receipt_footer_lines = '{}', active = true where id = '${storeId}';
         insert into public.printers (id, business_id, store_id, name, host, port, width, active)
           values ('${ID.printer}', '${ID.business}', '${storeId}', 'P', '192.168.1.50', 9100, 48, true);
         update public.printers set name = 'P2', host = 'printer.local', port = 9101, width = 42, active = true
           where id = '${ID.printer}';
         insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no, ptu_issued_on,
             invoice_serial_width, receipt_printer_id)
           values ('${ID.till}', '${ID.business}', '${storeId}', 'T1', 'MIN-1', 'SN-1', 'PTU-1', null, 10, '${ID.printer}');
         update public.tills set name = 'T1b', ptu_issued_on = '2026-01-01', invoice_serial_width = 8,
             receipt_printer_id = null where id = '${ID.till}';`,
      ),
    );
    const code = db
      .sql(asUser(ID.owner, `select public.issue_till_pairing_code(p_till => '${ID.till}');`))
      .split('\n')
      .find((l) => /^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(l));
    expect(code).toBeDefined();
    expect(() =>
      db.sql(
        asUser(
          ID.owner,
          `select till_id, expires_at from public.till_pairing_status where business_id = '${ID.business}' order by expires_at;`,
        ),
      ),
    ).not.toThrow();
  });

  it('owner: till_sync_overview, retire_till and cancel_till_retire; status is not writable', () => {
    const storeId = db
      .sql(`select id from public.stores where business_id = '${ID.business}';`)
      .trim();
    const overview = (): string =>
      db.sql(
        asUser(
          ID.owner,
          `select status, waiting_records, sealed from public.till_sync_overview('${storeId}');`,
        ),
      );
    expect(overview()).toContain('active|0|f');
    db.sql(asUser(ID.owner, `select public.retire_till('${ID.till}');`));
    expect(overview()).toContain('retiring|0|f');
    expect(() =>
      db.sql(
        asUser(ID.owner, `update public.tills set status = 'retired' where id = '${ID.till}';`),
      ),
    ).toThrow(/permission denied/);
    db.sql(asUser(ID.owner, `select public.cancel_till_retire('${ID.till}');`));
    expect(overview()).toContain('active|0|f');
  });

  it('owner: business, tax settings, menu tables, PLU prices, CSV import', () => {
    db.sql(
      asUser(
        ID.owner,
        `update public.businesses set registered_name = 'Biz2', trade_name = null, tin = '123456789',
           head_office_branch_code = '00000', registered_address = 'Addr2', vat_registered = false
           where id = '${ID.business}';
         update public.tax_settings set vat_rate_bp = 0, sc_discount_bp = 2000, pwd_discount_bp = 2000,
           rounding = 'half-up' where business_id = '${ID.business}';
         insert into public.departments (business_id, code, name) values ('${ID.business}', 'D1', 'Drinks');
         update public.departments set code = 'D1', name = 'Drinks2' where business_id = '${ID.business}';
         insert into public.sales_categories (business_id, name, price_level, tax_class_override, service_charge_bp, sort_order, active)
           values ('${ID.business}', 'Dine In', 1, null, 1000, 1, true);
         update public.sales_categories set name = 'Dine In', price_level = 2, tax_class_override = 'vatable',
           service_charge_bp = 0, sort_order = 2, active = true where business_id = '${ID.business}';
         insert into public.tender_types (business_id, code, name, kind, opens_drawer, allows_change, requires_reference, active)
           values ('${ID.business}', 'CASH', 'Cash', 'cash', true, true, false, true);
         update public.tender_types set name = 'Cash2', kind = 'cash', opens_drawer = true, allows_change = true,
           requires_reference = false, active = true where business_id = '${ID.business}';
         insert into public.void_reasons (business_id, code, label, kind, active)
           values ('${ID.business}', 'W', 'Wrong', 'line-void', true);
         update public.void_reasons set label = 'Wrong2', kind = 'refund', active = true where business_id = '${ID.business}';
         insert into public.plus (business_id, code, name, name_alt, department_id, tax_class, sc_pwd_eligible, open_price, active)
           values ('${ID.business}', 'P1', 'Coffee', null, (select id from public.departments limit 1), 'vatable', true, false, true);
         update public.plus set name = 'Coffee2', name_alt = 'Kape', department_id = null, tax_class = 'vat-exempt',
           sc_pwd_eligible = true, open_price = false, active = true where code = 'P1';
         insert into public.plu_prices (plu_id, business_id, level, price)
           select id, business_id, 1, 15000 from public.plus where code = 'P1';
         update public.plu_prices set price = 16000 where plu_id = (select id from public.plus where code = 'P1') and level = 1;
         delete from public.plu_prices where plu_id = (select id from public.plus where code = 'P1') and level = 1;`,
      ),
    );
    const counts = db.sql(
      asUser(
        ID.owner,
        `select public.import_plus(p_business => '${ID.business}', p_rows => '[
           {"code":"P1","name":"Coffee","nameAlt":null,"departmentCode":"D1","taxClass":"vatable",
            "scPwdEligible":true,"openPrice":false,"prices":[15000,null,null,null,null,null,null,null,null,null]},
           {"code":"P2","name":"Tea","nameAlt":null,"departmentCode":null,"taxClass":"vatable",
            "scPwdEligible":true,"openPrice":false,"prices":[9000,null,null,null,null,null,null,null,null,null]}
         ]'::jsonb);`,
      ),
    );
    expect(counts).toContain('"inserted": 1');
    expect(counts).toContain('"updated": 1');
  });

  it('owner: whoami, staff, staff PIN permission check, sales views', () => {
    const who = db.sql(asUser(ID.owner, 'select public.app_whoami();'));
    expect(who).toContain('"isPlatformAdmin": false');
    expect(who).toContain(ID.business);
    db.sql(
      asUser(
        ID.owner,
        `insert into public.staff (business_id, employee_no, name, role, store_ids, active)
           values ('${ID.business}', '001', 'Ana', 'cashier', '{}', true);
         update public.staff set employee_no = '001', name = 'Ana B', role = 'supervisor', store_ids = '{}', active = true
           where business_id = '${ID.business}';`,
      ),
    );
    const staffId = db.sql(`select id from public.staff limit 1;`).trim();
    expect(
      db.sql(asUser(ID.owner, `select public.can_set_staff_pin(p_staff => '${staffId}');`)),
    ).toContain('t');
    db.sql(
      asUser(
        ID.owner,
        `select * from public.daily_sales where business_id = '${ID.business}'
           and business_date >= '2026-01-01' and business_date <= '2026-12-31' order by business_date desc;
         select * from public.z_readings where business_id = '${ID.business}' order by business_date desc;
         select * from public.journal_gaps where business_id = '${ID.business}';
         select event_id, business_id, store_id, till_id, seq, type, schema_version, occurred_at_raw, business_date,
           actor_id, training, payload, prev_hash, hash from public.journal_events
           where till_id = '${ID.till}' and business_date >= '2026-01-01' order by seq;
         select business_id, user_id, role from public.memberships;
         select id, business_id, name, active from public.stores;`,
      ),
    );
  });

  it('platform admin: create_business, supplier upsert, overview reads', () => {
    const created = db.sql(
      asUser(
        ID.admin,
        `select public.create_business(p => '{"registeredName":"New Co","tradeName":null,"tin":"223456789",
           "headOfficeBranchCode":"00000","registeredAddress":"Somewhere","vatRegistered":true}'::jsonb);`,
      ),
    );
    expect(created).toMatch(/[0-9a-f-]{36}/);
    db.sql(
      asUser(
        ID.admin,
        `insert into public.platform_settings (id, supplier_name, supplier_address, supplier_tin, accreditation_no,
             accreditation_issued_on, accreditation_valid_until)
           values (true, 'Sup', 'Addr', '123456789', 'ACC-1', '2026-01-01', null)
           on conflict (id) do update set id = excluded.id, supplier_name = excluded.supplier_name,
             supplier_address = excluded.supplier_address, supplier_tin = excluded.supplier_tin,
             accreditation_no = excluded.accreditation_no, accreditation_issued_on = excluded.accreditation_issued_on,
             accreditation_valid_until = excluded.accreditation_valid_until;
         select supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on,
           accreditation_valid_until from public.platform_settings where id = true;
         select id, registered_name, trade_name, tin, vat_registered, created_at from public.businesses;
         select business_id, user_id, role from public.memberships;
         select id, business_id, name, active from public.stores;
         select store_id, business_id, last_seen_at, auth_user_id from public.hubs;`,
      ),
    );
  });

  it('the old PostgREST-style upsert on plu_prices is refused (why the editor inserts/updates)', () => {
    db.sql(
      `insert into public.plu_prices (plu_id, business_id, level, price)
         select id, business_id, 3, 100 from public.plus where code = 'P1';`,
    );
    expect(() =>
      db.sql(
        asUser(
          ID.owner,
          `insert into public.plu_prices (plu_id, business_id, level, price)
             select id, business_id, 3, 100 from public.plus where code = 'P1'
           on conflict (plu_id, level) do update set plu_id = excluded.plu_id, business_id = excluded.business_id,
             level = excluded.level, price = excluded.price;`,
        ),
      ),
    ).toThrow(/permission denied/);
  });
});
