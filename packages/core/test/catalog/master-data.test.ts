import { describe, it, expect } from 'vitest';
import {
  validateStoreMasterData,
  validateMasterData,
  tillSnapshot,
  tillStatus,
  CoreError,
  type StoreMasterData,
} from '../../src/index.js';
import { sampleStoreMaster, sampleMaster } from '../../src/testing/index.js';

type Mutator = (m: StoreMasterData) => void;
const errorsFor = (mut: Mutator): string[] => {
  const m = sampleStoreMaster();
  mut(m);
  const r = validateStoreMasterData(m);
  if (r.ok) throw new Error('expected rejection');
  return r.errors;
};

describe('fixtures', () => {
  it('are valid and fresh each call', () => {
    expect(validateStoreMasterData(sampleStoreMaster()).ok).toBe(true);
    expect(validateMasterData(sampleMaster()).ok).toBe(true);
    const a = sampleStoreMaster();
    a.plus[0]!.code = 'X';
    expect(sampleStoreMaster().plus[0]!.code).toBe('ADOBO');
  });
  it('have the specified content', () => {
    const m = sampleMaster();
    expect(m.business.tin).toBe('000123456');
    expect(m.till.min).toBe('MIN-0001');
    expect(m.till.ptuNo).toBe('PTU-0001');
    expect(m.receiptPrinter).toEqual({
      id: 'printer-1',
      name: 'Receipt printer',
      host: '192.168.1.50',
      port: 9100,
      width: 48,
    });
    expect(m.plus.map((p) => p.code)).toEqual(['ADOBO', 'RICE', 'MINERAL', 'OPEN', 'BEER']);
    expect(m.users.map((u) => u.employeeNo)).toEqual(['1001', '2001', '3001']);
  });
});

describe('validateStoreMasterData rejects', () => {
  it('duplicate PLU codes', () => {
    expect(errorsFor((m) => (m.plus[1]!.code = 'ADOBO'))).toContain(
      "plus[1].code: duplicate 'ADOBO'",
    );
  });
  it('prices of length 9', () => {
    expect(errorsFor((m) => m.plus[2]!.prices.pop())).toContain(
      'plus[2].prices: length must be 10',
    );
  });
  it('invoiceSerialWidth < 6', () => {
    expect(errorsFor((m) => (m.tills[0]!.invoiceSerialWidth = 5))[0]).toContain(
      'tills[0].invoiceSerialWidth',
    );
  });
  it('priceLevel 11', () => {
    expect(
      errorsFor((m) => ((m.salesCategories[0] as { priceLevel: number }).priceLevel = 11))[0],
    ).toContain('salesCategories[0].priceLevel');
  });
  it('missing business.tin', () => {
    expect(errorsFor((m) => delete (m.business as Partial<typeof m.business>).tin)).toContain(
      'business.tin: must be 9 digits, no dashes',
    );
  });
  it("a businessDayCutoff of '25:00'", () => {
    expect(errorsFor((m) => (m.store.businessDayCutoff = '25:00'))[0]).toContain(
      'store.businessDayCutoff',
    );
  });
  it('serviceChargeBp > 2000', () => {
    expect(errorsFor((m) => (m.salesCategories[0]!.serviceChargeBp = 2001 as never))[0]).toContain(
      'salesCategories[0].serviceChargeBp',
    );
  });
  it('a negative or fractional price', () => {
    expect(errorsFor((m) => (m.plus[0]!.prices[0] = -1 as never))[0]).toContain(
      'plus[0].prices[0]',
    );
    expect(errorsFor((m) => (m.plus[0]!.prices[0] = 1.5 as never))[0]).toContain(
      'plus[0].prices[0]',
    );
  });
  it('bad tax settings', () => {
    expect(
      errorsFor((m) => ((m.taxSettings as { rounding: string }).rounding = 'up'))[0],
    ).toContain('taxSettings:');
  });
  it('duplicate ids and tender codes', () => {
    expect(errorsFor((m) => (m.tenderTypes[1]!.id = 'tender-cash'))).toContain(
      "tenderTypes[1].id: duplicate 'tender-cash'",
    );
    expect(errorsFor((m) => (m.users[1]!.employeeNo = '1001'))).toContain(
      "users[1].employeeNo: duplicate '1001'",
    );
  });
  it('wrong types and enums', () => {
    expect(errorsFor((m) => ((m.users[0] as { role: string }).role = 'boss'))[0]).toContain(
      'users[0].role',
    );
    expect(errorsFor((m) => ((m.plus[0] as { active: unknown }).active = 'yes'))[0]).toContain(
      'plus[0].active: must be a boolean',
    );
    expect(errorsFor((m) => ((m.printers[0] as { width: number }).width = 80))[0]).toContain(
      'printers[0].width',
    );
    expect(errorsFor((m) => (m.supplier.accreditationIssuedOn = '12/01/2026'))[0]).toContain(
      'supplier.accreditationIssuedOn',
    );
    expect(errorsFor((m) => (m.issuedAt = 'yesterday'))[0]).toContain('issuedAt');
  });
  it('a till pointing at a missing printer, or pairing for a missing till', () => {
    expect(errorsFor((m) => (m.tills[0]!.receiptPrinterId = 'nope'))[0]).toContain(
      "unknown printer 'nope'",
    );
    expect(errorsFor((m) => (m.tillPairing[0]!.tillId = 'nope'))[0]).toContain(
      "unknown till 'nope'",
    );
  });
  it('a PLU in an unknown department', () => {
    expect(errorsFor((m) => (m.plus[0]!.departmentId = 'dept-x'))[0]).toContain(
      'unknown department',
    );
  });
  it('non-objects', () => {
    expect(validateStoreMasterData(null).ok).toBe(false);
    expect(validateStoreMasterData('x').ok).toBe(false);
    expect(validateMasterData([]).ok).toBe(false);
  });
});

describe('validateMasterData rejects', () => {
  it('a snapshot with a bad till or inconsistent printer', () => {
    const m = sampleMaster();
    m.till.invoiceSerialWidth = 3;
    const r = validateMasterData(m);
    expect(r.ok).toBe(false);
    const m2 = sampleMaster();
    m2.receiptPrinter = null;
    const r2 = validateMasterData(m2);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors[0]).toContain('receiptPrinter');
    const m3 = sampleMaster();
    m3.plus[0]!.prices = [];
    const r3 = validateMasterData(m3);
    if (!r3.ok) expect(r3.errors).toContain('plus[0].prices: length must be 10');
    else throw new Error('expected rejection');
  });
});

describe('tillSnapshot', () => {
  it("picks the till's registration and printer; drops tills, printers, tillPairing", () => {
    const store = sampleStoreMaster();
    const snap = tillSnapshot(store, 'till-1');
    expect(snap.till).toEqual(store.tills[0]);
    expect(snap.receiptPrinter).toEqual(store.printers[0]);
    expect(snap).not.toHaveProperty('tills');
    expect(snap).not.toHaveProperty('printers');
    expect(snap).not.toHaveProperty('tillPairing');
    expect(snap.plus).toEqual(store.plus);
  });
  it('gives null printer when the till has none', () => {
    const store = sampleStoreMaster();
    store.tills[0]!.receiptPrinterId = null;
    expect(tillSnapshot(store, 'till-1').receiptPrinter).toBeNull();
  });
  it('unknown till -> UNKNOWN_TILL', () => {
    try {
      tillSnapshot(sampleStoreMaster(), 'till-9');
      throw new Error('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(CoreError);
      expect((e as CoreError).code).toBe('UNKNOWN_TILL');
    }
  });
});

describe('till status', () => {
  it('fixtures carry status active', () => {
    expect(sampleStoreMaster().tills[0]?.status).toBe('active');
    expect(sampleMaster().till.status).toBe('active');
  });
  it('accepts a missing status and defaults it from active', () => {
    const m = sampleStoreMaster();
    const till = m.tills[0]!;
    delete till.status;
    expect(validateStoreMasterData(m).ok).toBe(true);
    expect(tillStatus(till)).toBe('active');
    expect(tillStatus({ ...till, active: false })).toBe('retired');
  });
  it('an explicit status wins over active', () => {
    const till = sampleStoreMaster().tills[0]!;
    expect(tillStatus({ ...till, status: 'retiring' })).toBe('retiring');
    expect(tillStatus({ ...till, active: false, status: 'retired' })).toBe('retired');
  });
  it('accepts every status and rejects an unknown one', () => {
    for (const s of ['active', 'retiring', 'retired'] as const) {
      const m = sampleStoreMaster();
      m.tills[0]!.status = s;
      expect(validateStoreMasterData(m).ok).toBe(true);
    }
    expect(
      errorsFor((m) => ((m.tills[0] as unknown as { status: string }).status = 'gone')),
    ).toContain('tills[0].status: must be one of active, retiring, retired');
  });
  it('tillSnapshot keeps the status', () => {
    const m = sampleStoreMaster();
    m.tills[0]!.status = 'retiring';
    expect(tillSnapshot(m, 'till-1').till.status).toBe('retiring');
  });
});
