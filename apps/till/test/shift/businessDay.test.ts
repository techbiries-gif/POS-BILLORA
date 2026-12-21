import { describe, it, expect } from 'vitest';
import { sampleCarts, sampleMaster, sealAll } from '@pos-base/core/testing';
import {
  buildInvoice,
  centavos,
  computeZReading,
  foldTillState,
  makeEvent,
  type BusinessDate,
  type EnvelopeArgs,
  type EventId,
  type EventType,
  type IsoTimestamp,
  type JournalEvent,
  type PayloadByType,
  type UnsealedEvent,
  type UserId,
} from '../../src/core';
import { sellingGate } from '../../src/shift/businessDay';

const master = sampleMaster();
const ana = '1001' as UserId;
let n = 0;
const env = (at: string, date: string, training = false): EnvelopeArgs => ({
  eventId: `e-${String(++n)}` as EventId,
  businessId: master.business.id,
  storeId: master.store.id,
  tillId: master.till.id,
  occurredAt: at as IsoTimestamp,
  businessDate: date as BusinessDate,
  actorId: ana,
  training,
});
const ev = <T extends EventType>(
  type: T,
  payload: PayloadByType[T],
  at: string,
  date: string,
): UnsealedEvent => makeEvent(type, payload, env(at, date));

const SALE_AT = '2026-12-05T12:00:00.000+08:00';
const saleUnsealed = (): UnsealedEvent[] => {
  const invoice = buildInvoice({
    cart: sampleCarts().takeOutAdoboRice,
    master,
    payments: [{ tenderTypeId: 'tender-cash', kind: 'cash', amount: centavos(60000) }],
    id: 'inv-1' as never,
    serialNo: 1,
    businessDate: '2026-12-05' as BusinessDate,
    issuedAt: SALE_AT as IsoTimestamp,
    cashierId: ana,
    training: false,
  });
  return [
    ev(
      'shift.opened',
      { shiftId: 'sh-1', openingFloat: centavos(200000) },
      '2026-12-05T08:00:00.000+08:00',
      '2026-12-05',
    ),
    ev('sale.completed', { invoice }, SALE_AT, '2026-12-05'),
  ];
};
const saleDay = (): JournalEvent[] => sealAll(saleUnsealed());

const gate = (events: JournalEvent[], now: string, cutoff = master.store.businessDayCutoff) =>
  sellingGate(new Date(now), {
    state: foldTillState(events),
    master: { store: { ...master.store, businessDayCutoff: cutoff } },
    lastAt: events[events.length - 1]?.occurredAt ?? null,
  });

describe('sellingGate', () => {
  it('blocks a new business day while the previous Z is pending', () => {
    expect(gate(saleDay(), '2026-12-06T06:00:00.000+08:00')).toEqual({
      ok: false,
      reason: 'z-pending',
      day: '2026-12-05',
    });
  });

  it('before the 05:00 cut-off it is still the same business day', () => {
    expect(gate(saleDay(), '2026-12-06T04:30:00.000+08:00')).toEqual({
      ok: true,
      businessDate: '2026-12-05',
    });
  });

  it('with the Z taken, the new day opens', () => {
    const raw = saleUnsealed();
    const z = computeZReading(sealAll(raw), {
      businessDate: '2026-12-05' as BusinessDate,
      to: '2026-12-05T23:00:00.000+08:00' as IsoTimestamp,
    });
    const events = sealAll([
      ...raw,
      ev('reading.z', { reading: z }, '2026-12-05T23:00:00.000+08:00', '2026-12-05'),
    ]);
    expect(gate(events, '2026-12-06T06:00:00.000+08:00')).toEqual({
      ok: true,
      businessDate: '2026-12-06',
    });
  });

  it('after the Z, selling the same business date is refused with the configured cut-off', () => {
    const raw = saleUnsealed();
    const z = computeZReading(sealAll(raw), {
      businessDate: '2026-12-05' as BusinessDate,
      to: '2026-12-05T23:00:00.000+08:00' as IsoTimestamp,
    });
    const events = sealAll([
      ...raw,
      ev('reading.z', { reading: z }, '2026-12-05T23:00:00.000+08:00', '2026-12-05'),
    ]);
    // 05:10 is already Dec 6 under the default 05:00 cut-off but still Dec 5 under 05:30
    expect(gate(events, '2026-12-06T05:10:00.000+08:00', '05:30')).toEqual({
      ok: false,
      reason: 'z-done',
      cutoff: '05:30',
    });
    expect(gate(events, '2026-12-06T05:40:00.000+08:00', '05:30')).toEqual({
      ok: true,
      businessDate: '2026-12-06',
    });
  });

  it('now earlier than the last entry by 10 minutes blocks as clock-backwards', () => {
    const r = gate(saleDay(), '2026-12-05T11:50:00.000+08:00');
    expect(r).toEqual({ ok: false, reason: 'clock-backwards', lastAt: SALE_AT });
  });

  it('within the 2 minute tolerance it is fine', () => {
    expect(gate(saleDay(), '2026-12-05T11:58:30.000+08:00').ok).toBe(true);
  });

  it('clock check still applies in training mode, Z gate does not', () => {
    const events = sealAll([
      ...saleUnsealed(),
      ev(
        'training.started',
        { supervisorId: '2001' as UserId },
        '2026-12-05T13:00:00.000+08:00',
        '2026-12-05',
      ),
    ]);
    expect(gate(events, '2026-12-06T06:00:00.000+08:00').ok).toBe(true);
    expect(gate(events, '2026-12-05T12:30:00.000+08:00')).toMatchObject({
      ok: false,
      reason: 'clock-backwards',
    });
  });

  it('empty journal: ok on the current business date', () => {
    expect(
      sellingGate(new Date('2026-12-06T09:00:00.000+08:00'), {
        state: foldTillState([]),
        master,
        lastAt: null,
      }),
    ).toEqual({ ok: true, businessDate: '2026-12-06' });
  });
});
