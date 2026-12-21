// Generates supabase/tests/075_event_hash.test.sql: a pgTAP file whose fixtures are produced by core
// (sealEvent / hashEvent / canonicalJson), so the cloud's SQL hash (app.event_hash) is checked against the
// real thing. The vitest test/event-hash-vectors.test.ts fails when the committed file is stale; regenerate
// with `corepack pnpm --filter @pos-base/supabase gen:event-hash-vectors`.
import { canonicalJson, hashEvent, sealEvent, type JournalEvent } from '@pos-base/core';
import { KNOWN_EVENT } from '@pos-base/core/testing';

const BIZ = '00000000-0000-4000-8000-00000000b001';
const STORE = '00000000-0000-4000-8000-00000000a001';
const HUB = '00000000-0000-4000-8000-00000000c001';
const TILL = '00000000-0000-4000-8000-00000000d001';
const TILL_GAP = '00000000-0000-4000-8000-00000000d002';
const ACTOR = '00000000-0000-4000-8000-0000000000aa';
const SUPERVISOR = '00000000-0000-4000-8000-0000000000ab';

const eid = (n: number): string => `00000000-0000-4000-8000-0000000e${String(n).padStart(4, '0')}`;

type Unsealed = Omit<JournalEvent, 'seq' | 'prevHash' | 'hash'>;

const env = (
  n: number,
  tillId: string,
  type: string,
  payload: unknown,
  training = false,
): Unsealed =>
  ({
    eventId: eid(n),
    businessId: BIZ,
    storeId: STORE,
    tillId,
    type,
    schemaVersion: 1,
    occurredAt: `2026-12-05T12:${String(n % 60).padStart(2, '0')}:00.000+08:00`,
    businessDate: '2026-12-05',
    actorId: ACTOR,
    training,
    payload,
  }) as unknown as Unsealed;

const totals = {
  grossSales: 123456789012, // a large centavo value
  vatableSales: 0,
  vatAmount: 0,
  vatExemptSales: 100000,
  zeroRatedSales: 0,
  scPwdVatRemoved: 10714,
  scDiscount: 18857,
  pwdDiscount: 0,
  serviceCharge: 0,
  serviceChargeVat: 0,
  totalDue: 70429,
};

const invoice = {
  ...(KNOWN_EVENT.payload as unknown as { invoice: Record<string, unknown> }).invoice,
  documentNo: '0000000042',
  serialNo: 42,
  buyer: { name: 'Juan Dela Peña ₱ 😀', tin: '123-456-789-000', address: 'Calle Ñandú, Makati' },
  scPwd: {
    kind: 'sc',
    holderName: 'Lola Concepción Peña',
    idNo: 'OSCA-0001',
    share: 1,
    base: 112000,
    discount: 18857,
  },
  lines: [
    {
      lineId: 'L0',
      pluId: 'plu-adobo',
      name: 'Adobo ng Peña ₱ (large)',
      qty: 1.5,
      unitPrice: 25000,
      gross: 37500,
      note: null,
      mods: [
        { name: 'extra "sarsa"', price: 0 },
        { name: 'no onions\\garlic', price: 500 },
      ],
    },
    { lineId: 'L1', pluId: 'plu-rice', name: 'Kanin', qty: 0, unitPrice: 5000, gross: 0, mods: [] },
  ],
  totals,
  payments: [
    { tenderTypeId: 'tender-cash', kind: 'cash', amount: 70429 },
    { tenderTypeId: 'tender-card', kind: 'card', amount: 0, ref: null },
  ],
  change: 0,
};

const payloads: Array<[string, unknown, boolean?]> = [
  [
    'till.initialized',
    {
      gtCarriedForward: 0,
      zCounterCarriedForward: 0,
      gtResetCounter: 0,
      nextSerials: { invoice: 1, void: 1, refund: 1, training: 1 },
    },
  ],
  ['shift.opened', { shiftId: 'shift-1', openingFloat: 0 }],
  ['sale.completed', { invoice }],
  [
    'line.voided',
    {
      cartId: 'cart-1',
      line: invoice.lines[0],
      reasonId: 'reason-1',
      reasonText: 'Mali ang order — "ulit" \\ tab\t newline\n bell\u0007 del\u007f ls ',
      supervisorId: SUPERVISOR,
    },
  ],
  [
    'invoice.voided',
    {
      invoiceId: 'inv-0001',
      invoiceDocumentNo: '0000000042',
      slipNo: 1,
      slipDocumentNo: 'V-0000000001',
      reasonId: 'reason-1',
      supervisorId: SUPERVISOR,
      reversed: totals,
      payments: invoice.payments,
    },
  ],
  [
    'refund.issued',
    {
      originalInvoiceId: 'inv-0001',
      originalDocumentNo: '0000000042',
      slipNo: 1,
      slipDocumentNo: 'R-0000000001',
      reasonId: 'reason-1',
      supervisorId: SUPERVISOR,
      lines: [{ lineId: 'L0', qty: 0.5 }],
      refunded: { ...totals, grossSales: 12500 },
      payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: 12500 }],
    },
  ],
  [
    'reading.x',
    {
      reading: {
        xCounter: 1,
        cashier: 'Peña',
        totals,
        byTender: [
          [1, 2],
          [3, [4, { z: 1, a: null }]],
        ],
      },
    },
  ],
  [
    'reading.z',
    {
      reading: {
        zCounter: 1,
        gtResetCounter: 0,
        oldGrandTotal: 0,
        newGrandTotal: 123456789012,
        totals: {
          firstInvoice: '0000000001',
          lastInvoice: '0000000042',
          ...totals,
          voidAmount: 0,
          refundAmount: 12500,
          netSales: 123456776512,
        },
      },
    },
  ],
  [
    'drawer.opened',
    {
      reason: 'no-sale',
      noSaleReason: 'other',
      note: 'Tip ₱5 😀 é    \u0000'.replace('\u0000', '\u0001'),
      slipAt: '2026-12-05T12:08:00.000+08:00',
    },
  ],
  ['print.result', { sourceEventId: eid(3), jobId: 'job-1', via: 'hub', status: 'printed' }, true],
  ['till.retired', { lastInvoiceDocumentNo: '0000000042' }],
];

const chainOf = (
  tillId: string,
  list: Array<[string, unknown, boolean?]>,
  firstEvent: number,
): JournalEvent[] => {
  const out: JournalEvent[] = [];
  list.forEach(([type, payload, training], i) => {
    out.push(
      sealEvent(out[out.length - 1] ?? null, env(firstEvent + i, tillId, type, payload, training)),
    );
  });
  return out;
};

export interface Vectors {
  main: JournalEvent[];
  /** seq 1..3 of a second till; 3 is pushed before 2. */
  gap: JournalEvent[];
  /** a validly sealed seq 2 for the gap till whose hash is not the one seq 3 points back at. */
  gapOther2: JournalEvent;
  /** a validly sealed seq 2 of the main till built over a bogus predecessor hash. */
  wrongPrev2: JournalEvent;
  canonical: Array<{ name: string; value: unknown; canonical: string }>;
}

export const buildVectors = (): Vectors => {
  const main = chainOf(TILL, payloads, 1);
  const gap = chainOf(
    TILL_GAP,
    [
      ['shift.opened', { shiftId: 's-1', openingFloat: 5000 }],
      ['shift.closed', { shiftId: 's-1', declaredCash: 5000, expectedCash: 5000 }],
      ['drawer.opened', { reason: 'sale' }],
    ],
    100,
  );
  const gapOther2 = sealEvent(
    gap[0] as JournalEvent,
    env(150, TILL_GAP, 'shift.closed', { shiftId: 's-1', declaredCash: 4000, expectedCash: 5000 }),
  );
  const wrongPrev2 = sealEvent(
    { seq: 1, hash: 'f'.repeat(64) },
    env(200, TILL, 'shift.opened', { shiftId: 'shift-1', openingFloat: 0 }),
  );
  const canonical: Vectors['canonical'] = [
    [
      'scalars',
      { n: 0, neg: -5, big: 123456789012, dec: 0.25, t: true, f: false, nul: null, s: '' },
    ],
    ['nested', { z: [1, [2, [3, { y: [], x: {} }]]], a: { b: { c: [null] } } }],
    ['key order by UTF-16 unit', { '\u{10000}': 1, '': 2, a: 3, B: 4, '': 5, ab: 6, a1: 7 }],
    ['unicode strings', { peña: 'Peña ₱ 😀 é  ', e: 'a"b\\c\u0008\u000c\n\r\t\u001f\u007f' }],
    ['decimals', [0.5, 1.5, 100.25, 0.000001, 123456789.123456, 9007199254740991, -0.5]],
  ].map(([name, value]) => ({
    name: name as string,
    value,
    canonical: canonicalJson(value),
  }));
  return { main, gap, gapOther2, wrongPrev2, canonical };
};

const tag = (label: string, body: string): string => {
  const t = `$${label}$`;
  if (body.includes(t)) throw new Error(`dollar-quote tag ${t} appears in the fixture`);
  return `${t}${body}${t}`;
};
const lit = (o: unknown, label = 'j'): string => `${tag(label, JSON.stringify(o))}::jsonb`;
const sq = (s: string): string => `'${s.replace(/'/g, "''")}'`;

const strip = (e: JournalEvent): Omit<JournalEvent, 'hash'> => {
  const rest: Record<string, unknown> = { ...e };
  delete rest['hash'];
  return rest as unknown as Omit<JournalEvent, 'hash'>;
};

export const renderTest = (): string => {
  const v = buildVectors();
  const L: string[] = [];
  const checks: string[] = [];
  const add = (sql: string): void => {
    checks.push(sql);
  };
  const push = (events: unknown[]): string => `public.hub_push_events(${lit(events, 'ev')})`;
  const statuses = (events: unknown[]): string =>
    `select string_agg((r ->> 'status') || coalesce(':' || (r ->> 'reason'), ''), ',' order by ord) ` +
    `from jsonb_array_elements(${push(events)}) with ordinality x(r, ord)`;

  // A. core's hashes and canonical strings, reproduced by the cloud.
  for (const e of v.main) {
    add(
      `select is(app.event_hash(${lit(e)}), ${sq(e.hash)}, ${sq(`core hash reproduced: seq ${e.seq} ${e.type}`)});`,
    );
    add(
      `select is(app.canonical_json(${lit(strip(e))}), ${tag('c', canonicalJson(strip(e)))}, ${sq(`core canonical JSON reproduced: seq ${e.seq} ${e.type}`)});`,
    );
    if (hashEvent(e) !== e.hash) throw new Error('core produced an inconsistent event');
  }
  for (const c of v.canonical) {
    add(
      `select is(app.canonical_json(${lit(c.value)}), ${tag('c', c.canonical)}, ${sq(`canonical JSON: ${c.name}`)});`,
    );
  }
  add(
    `select is(app.event_hash(${lit(KNOWN_EVENT)}), ${sq(KNOWN_EVENT.hash)}, 'core known-answer event (KNOWN_EVENT) reproduced');`,
  );

  // B. ingest.
  const first = v.main[0] as JournalEvent;
  const second = v.main[1] as JournalEvent;
  const tamperedPayload = { ...first, payload: { ...first.payload, gtCarriedForward: 1 } };
  const flipped = { ...first, hash: (first.hash[0] === 'a' ? 'b' : 'a') + first.hash.slice(1) };
  const withExtra = { ...first, note: 'extra' };
  add(
    `select is((${statuses([tamperedPayload])}), 'rejected:hash_mismatch', 'tampered payload with the old hash is rejected: hash_mismatch');`,
  );
  add(
    `select is((${statuses([flipped])}), 'rejected:hash_mismatch', 'altered hash is rejected: hash_mismatch');`,
  );
  add(
    `select is((${statuses([withExtra])}), 'rejected:invalid', 'a stray envelope key is rejected: invalid');`,
  );
  add(
    `select is((select count(*)::int from public.journal_events), 0, 'rejected events were not stored');`,
  );
  add(`select is((${statuses([first])}), 'accepted', 'untouched seq 1 is accepted');`);
  add(
    `select is((${statuses([v.wrongPrev2])}), 'rejected:chain_break', 'correctly hashed seq 2 over the wrong prevHash is rejected: chain_break');`,
  );
  add(
    `select is((${statuses([{ ...second, payload: { shiftId: 'shift-1', openingFloat: 1 } }])}), 'rejected:hash_mismatch', 'seq 2 with the right prevHash but a tampered payload is rejected: hash_mismatch');`,
  );
  add(
    `select is((select count(*)::int from public.journal_events), 1, 'still only seq 1 stored');`,
  );
  add(
    `select is((${statuses(v.main)}), ${sq(['duplicate', ...v.main.slice(1).map(() => 'accepted')].join(','))}, 'the whole core chain is accepted (seq 1 a duplicate)');`,
  );
  add(
    `select is((select count(*)::int from public.journal_events where till_id = ${sq(TILL)}), ${v.main.length}, 'every event of the chain is stored');`,
  );
  add(
    `select is((select jsonb_agg(e order by (e ->> 'seq')::int) from jsonb_array_elements(public.hub_fetch_events(0, 1000) -> 'events') e where e ->> 'tillId' = ${sq(TILL)}), ${lit(v.main, 'ev')}, 'what the hub fetches back is exactly what core produced');`,
  );
  // gap fill: forward link
  const [g1, g2, g3] = v.gap as [JournalEvent, JournalEvent, JournalEvent];
  add(
    `select is((${statuses([g1, g3])}), 'accepted,accepted', 'gap till: seq 1 and seq 3 accepted (gap allowed)');`,
  );
  add(
    `select is((${statuses([v.gapOther2])}), 'rejected:chain_break', 'a gap fill that does not match the stored seq 3 prevHash is rejected: chain_break');`,
  );
  add(
    `select is((${statuses([g2])}), 'accepted', 'the gap fill that matches both neighbours is accepted');`,
  );

  L.push(
    '-- GENERATED by supabase/test-support/event-hash-vectors.ts from core (sealEvent, hashEvent, canonicalJson).',
    '-- Do not edit: run `corepack pnpm --filter @pos-base/supabase gen:event-hash-vectors`. The vitest',
    '-- supabase/test/event-hash-vectors.test.ts fails when this file is stale.',
    '--',
    '-- The cloud (app.canonical_json / app.event_hash / hub_push_events) must reproduce core byte for byte, and',
    '-- must refuse events whose hash or chain link does not verify.',
    'begin;',
    `select plan(${checks.length});`,
    '',
    "select tests.create_user('hubuser') as hu \\gset",
    `insert into public.businesses (id, registered_name, tin, registered_address, vat_registered) values (${sq(BIZ)}, 'Biz', '123456789', 'Addr', true);`,
    `insert into public.stores (id, business_id, name, address, branch_code) values (${sq(STORE)}, ${sq(BIZ)}, 'S1', 'x', '00001');`,
    `insert into public.tills (id, business_id, store_id, name, min, machine_serial_no, ptu_no) values`,
    `  (${sq(TILL)}, ${sq(BIZ)}, ${sq(STORE)}, 'T1', 'MIN-1', 'SN1', 'PTU1'),`,
    `  (${sq(TILL_GAP)}, ${sq(BIZ)}, ${sq(STORE)}, 'T2', 'MIN-2', 'SN2', 'PTU2');`,
    '',
    `select tests.as_hub(:'hu', ${sq(HUB)}, ${sq(STORE)}, ${sq(BIZ)});`,
    '',
    ...checks,
    '',
    'select * from finish();',
    'rollback;',
    '',
  );
  return L.join('\n');
};
