// Generates fixtures/store-master.json and fixtures/journal-roundtrip.json from the real SQL
// (throwaway local PostgreSQL), and checks SQL <-> core agreement. Skipped without PostgreSQL.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type JournalEvent,
  type StoreMasterData,
  makeEvent,
  pairingCodeHash,
  validateEvent,
  validateStoreMasterData,
  verifyChain,
} from '@pos-base/core';
import { KNOWN_EVENT, KNOWN_PIN_HASH, sealAll } from '@pos-base/core/testing';
import { type TestDb, createTestDb, postgresAvailable } from '../../../scripts/db-test/lib.mjs';

const FIXTURES = new URL('../fixtures/', import.meta.url);

const ID = {
  business: '00000000-0000-4000-8000-0000000000b1',
  store: '00000000-0000-4000-8000-0000000000a1',
  printer: '00000000-0000-4000-8000-0000000000c1',
  till1: '00000000-0000-4000-8000-0000000000d1',
  till2: '00000000-0000-4000-8000-0000000000d2',
  dept: '00000000-0000-4000-8000-0000000000e1',
  plu1: '00000000-0000-4000-8000-0000000000f1',
  plu2: '00000000-0000-4000-8000-0000000000f2',
  cat: '00000000-0000-4000-8000-000000000a01',
  tender: '00000000-0000-4000-8000-000000000a02',
  voidReason: '00000000-0000-4000-8000-000000000a03',
  cashier: '00000000-0000-4000-8000-000000000a04',
  manager: '00000000-0000-4000-8000-000000000a05',
  hubUser: '00000000-0000-4000-8000-000000000a06',
  hub: '00000000-0000-4000-8000-000000000a07',
};
const EV = [
  '00000000-0000-4000-8000-00000000e001',
  '00000000-0000-4000-8000-00000000e002',
  '00000000-0000-4000-8000-00000000e003',
];

const asHub = `
  select set_config('request.jwt.claims', '${JSON.stringify({
    sub: ID.hubUser,
    role: 'authenticated',
    app_metadata: { kind: 'hub', hub_id: ID.hub, store_id: ID.store, business_id: ID.business },
  })}', true);
  set local role authenticated;`;

const seed = `
insert into public.platform_settings (supplier_name, supplier_address, supplier_tin, accreditation_no, accreditation_issued_on)
  values ('pos-base Software Inc.', '10 Software St, Makati City', '000987654', 'ACC-0001', '2026-12-01');
insert into public.businesses (id, registered_name, tin, registered_address, vat_registered)
  values ('${ID.business}', 'Sample Kainan Inc.', '000123456', '1 Ayala Ave, Makati City', true);
insert into public.tax_settings (business_id) values ('${ID.business}');
insert into public.stores (id, business_id, name, address, branch_code)
  values ('${ID.store}', '${ID.business}', 'Makati', '1 Ayala Ave, Makati City', '00001');
insert into public.hubs (id, business_id, store_id, auth_user_id, hostname)
  values ('${ID.hub}', '${ID.business}', '${ID.store}', '${ID.hubUser}', 'h-abcd2345.hub.pos-base.invalid');
insert into public.printers (id, business_id, store_id, name, host, active)
  values ('${ID.printer}', '${ID.business}', '${ID.store}', 'Receipt printer', '192.168.1.50', true);
insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no, receipt_printer_id) values
  ('${ID.till1}', '${ID.business}', '${ID.store}', 'Till 1', 'MIN-0001', 'SN-0001', 'PTU-0001', '${ID.printer}'),
  ('${ID.till2}', '${ID.business}', '${ID.store}', 'Till 2', 'MIN-0002', 'SN-0002', 'PTU-0002', null);
insert into public.sales_categories (id, business_id, name) values ('${ID.cat}', '${ID.business}', 'Dine-in');
insert into public.tender_types (id, business_id, code, name, kind) values ('${ID.tender}', '${ID.business}', 'CASH', 'Cash', 'cash');
insert into public.void_reasons (id, business_id, code, label, kind) values ('${ID.voidReason}', '${ID.business}', 'ERR', 'Error', 'line-void');
insert into public.departments (id, business_id, code, name) values ('${ID.dept}', '${ID.business}', 'FOOD', 'Food');
insert into public.plus (id, business_id, code, name, department_id) values
  ('${ID.plu1}', '${ID.business}', 'ADOBO', 'Chicken Adobo', '${ID.dept}'),
  ('${ID.plu2}', '${ID.business}', 'RICE', 'Steamed Rice', null);
insert into public.plu_prices (plu_id, business_id, level, price) values
  ('${ID.plu1}', '${ID.business}', 1, 25000), ('${ID.plu1}', '${ID.business}', 2, 24000),
  ('${ID.plu2}', '${ID.business}', 1, 5000), ('${ID.plu2}', '${ID.business}', 2, 5000);
insert into public.staff (id, business_id, employee_no, name, role, pin_hash, store_ids) values
  ('${ID.cashier}', '${ID.business}', 'E1001', 'Juan Cashier', 'cashier', '${KNOWN_PIN_HASH}', '{}'),
  ('${ID.manager}', '${ID.business}', 'E1002', 'Maria Manager', 'manager', '${KNOWN_PIN_HASH}', array['${ID.store}'::uuid]);
insert into public.till_pairing_codes (till_id, business_id, store_id, code_hash, expires_at)
  values ('${ID.till1}', '${ID.business}', '${ID.store}', '${pairingCodeHash('ABCDE-FGH1O')}', now() + interval '1 day');
`;

// psql prints the set_config() row first; the query result is the last line.
// Atomic, because the unit tests read these files concurrently in another worker.
const writeFixture = (name: string, value: unknown): void => {
  const tmp = new URL(`${name}.${process.pid}.tmp`, FIXTURES);
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, new URL(name, FIXTURES));
};

const omitSeal = (e: JournalEvent): Omit<JournalEvent, 'seq' | 'prevHash' | 'hash'> => {
  const rest: Partial<JournalEvent> = { ...e };
  delete rest.seq;
  delete rest.prevHash;
  delete rest.hash;
  return rest as Omit<JournalEvent, 'seq' | 'prevHash' | 'hash'>;
};

const run = (db: TestDb, sql: string): string => db.sql(sql).trim().split('\n').pop() ?? '';

describe.skipIf(!postgresAvailable())('cloud SQL <-> core contract (throwaway PostgreSQL)', () => {
  let db: TestDb;

  beforeAll(() => {
    db = createTestDb();
    db.sql(seed);
    mkdirSync(FIXTURES, { recursive: true });
  });
  afterAll(() => {
    db?.drop();
  });

  it('hub_masterdata(0) output passes core validateStoreMasterData; writes the fixture', () => {
    const out = run(db, `begin; ${asHub} select public.hub_masterdata(0)::text; commit;`);
    const md = JSON.parse(out) as StoreMasterData;
    md.issuedAt = '2026-12-05T08:00:00.000+08:00';
    for (const p of md.tillPairing) p.expiresAt = '2026-12-06T08:00:00.000+08:00';
    const checked = validateStoreMasterData(md);
    expect(checked.ok, JSON.stringify(checked)).toBe(true);
    expect(md.plus[0]?.prices).toHaveLength(10);
    expect(md.tillPairing).toHaveLength(1);
    writeFixture('store-master.json', md);
  });

  it('journal round trip: push, fetch, validate, chain, deep-equal', () => {
    const env = (i: number) => ({
      eventId: EV[i] as string,
      businessId: ID.business,
      storeId: ID.store,
      tillId: ID.till1,
      occurredAt: `2026-12-05T12:0${i}:00.000+08:00`,
      businessDate: '2026-12-05',
      actorId: ID.cashier,
      training: false,
    });
    const first = { ...KNOWN_EVENT, ...env(0) };
    const pushed: JournalEvent[] = sealAll([
      // strip seq/prevHash/hash: sealing recomputes them over the real ids
      omitSeal(first),
      makeEvent('shift.opened', { shiftId: 'shift-1', openingFloat: 10000 as never }, env(1)),
      makeEvent('drawer.opened', { reason: 'no-sale' }, env(2)),
    ] as never);
    expect(pushed[0]?.payload).toEqual(KNOWN_EVENT.payload);

    const tag = '$ev_json$';
    const res = run(
      db,
      `begin; ${asHub} select public.hub_push_events(${tag}${JSON.stringify(pushed)}${tag}::jsonb)::text; commit;`,
    );
    const results = JSON.parse(res) as Array<{ status: string }>;
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);

    const fetched = run(
      db,
      `begin; ${asHub} select public.hub_fetch_events(0, 1000)::text; commit;`,
    );
    const { events } = JSON.parse(fetched) as { events: JournalEvent[] };
    expect(events).toHaveLength(3);
    for (const e of events) expect(validateEvent(e).ok).toBe(true);
    expect(verifyChain(events)).toEqual({ ok: true });
    expect(events).toEqual(pushed);
    writeFixture('journal-roundtrip.json', events);
  });
});
