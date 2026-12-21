import { CoreError } from '../errors.js';
import { validateTaxSettings } from '../settings/tax-settings.js';
import {
  type MasterDataSnapshot,
  type StoreMasterData,
  type TillId,
  type TillRegistration,
  type TillStatus,
} from './types.js';

type Result<T> = { ok: true; value: T } | { ok: false; errors: string[] };
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Collects readable errors with their paths. */
class Check {
  readonly errors: string[] = [];

  obj(v: unknown, path: string): Obj | null {
    if (isObj(v)) return v;
    this.errors.push(`${path}: must be an object`);
    return null;
  }
  str(o: Obj, key: string, path: string, opts: { nonEmpty?: boolean } = {}): void {
    const v = o[key];
    if (typeof v !== 'string') this.errors.push(`${path}.${key}: must be a string`);
    else if (opts.nonEmpty === true && v.trim() === '')
      this.errors.push(`${path}.${key}: must not be empty`);
  }
  strOrNull(o: Obj, key: string, path: string): void {
    const v = o[key];
    if (v !== null && typeof v !== 'string')
      this.errors.push(`${path}.${key}: must be a string or null`);
  }
  bool(o: Obj, key: string, path: string): void {
    if (typeof o[key] !== 'boolean') this.errors.push(`${path}.${key}: must be a boolean`);
  }
  int(o: Obj, key: string, path: string, min: number, max = Number.MAX_SAFE_INTEGER): void {
    const v = o[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
      this.errors.push(`${path}.${key}: must be an integer between ${min} and ${max}`);
    }
  }
  oneOf(o: Obj, key: string, path: string, allowed: readonly (string | number)[]): void {
    const v = o[key];
    if (!allowed.some((a) => a === v)) {
      this.errors.push(`${path}.${key}: must be one of ${allowed.join(', ')}`);
    }
  }
  date(o: Obj, key: string, path: string, nullable: boolean): void {
    const v = o[key];
    if (nullable && v === null) return;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      this.errors.push(`${path}.${key}: must be a 'YYYY-MM-DD' date${nullable ? ' or null' : ''}`);
    }
  }
  timestamp(o: Obj, key: string, path: string): void {
    const v = o[key];
    if (
      typeof v !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v)
    ) {
      this.errors.push(`${path}.${key}: must be an ISO timestamp with offset`);
    }
  }
  array(v: unknown, path: string): unknown[] {
    if (Array.isArray(v)) return v as unknown[];
    this.errors.push(`${path}: must be an array`);
    return [];
  }
  /** Walks an array of objects, running `each` per item, then checks key uniqueness. */
  list(
    root: Obj,
    key: string,
    uniqueKeys: string[],
    each: (o: Obj, path: string, i: number) => void,
  ): Obj[] {
    const items = this.array(root[key], key);
    const objs: Obj[] = [];
    items.forEach((item, i) => {
      const path = `${key}[${i}]`;
      const o = this.obj(item, path);
      if (o === null) return;
      objs.push(o);
      each(o, path, i);
    });
    for (const uk of uniqueKeys) {
      const seen = new Set<unknown>();
      objs.forEach((o, i) => {
        const v = o[uk];
        if (typeof v !== 'string') return;
        if (seen.has(v)) this.errors.push(`${key}[${i}].${uk}: duplicate '${v}'`);
        seen.add(v);
      });
    }
    return objs;
  }
}

const TIN_RE = /^\d{9}$/;
const CUTOFF_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TILL_STATUSES: readonly TillStatus[] = ['active', 'retiring', 'retired'];
const TAX_CLASSES = ['vatable', 'vat-exempt', 'zero-rated'] as const;

const checkBusiness = (c: Check, v: unknown): void => {
  const o = c.obj(v, 'business');
  if (!o) return;
  c.str(o, 'id', 'business', { nonEmpty: true });
  c.str(o, 'registeredName', 'business', { nonEmpty: true });
  c.strOrNull(o, 'tradeName', 'business');
  if (typeof o.tin !== 'string' || !TIN_RE.test(o.tin)) {
    c.errors.push('business.tin: must be 9 digits, no dashes');
  }
  c.str(o, 'headOfficeBranchCode', 'business', { nonEmpty: true });
  c.str(o, 'registeredAddress', 'business');
  c.bool(o, 'vatRegistered', 'business');
};

const checkSupplier = (c: Check, v: unknown): void => {
  const o = c.obj(v, 'supplier');
  if (!o) return;
  c.str(o, 'name', 'supplier', { nonEmpty: true });
  c.str(o, 'address', 'supplier');
  if (typeof o.tin !== 'string' || !TIN_RE.test(o.tin)) {
    c.errors.push('supplier.tin: must be 9 digits, no dashes');
  }
  c.str(o, 'accreditationNo', 'supplier', { nonEmpty: true });
  c.date(o, 'accreditationIssuedOn', 'supplier', false);
  c.date(o, 'accreditationValidUntil', 'supplier', true);
};

const checkStore = (c: Check, v: unknown): void => {
  const o = c.obj(v, 'store');
  if (!o) return;
  c.str(o, 'id', 'store', { nonEmpty: true });
  c.str(o, 'name', 'store', { nonEmpty: true });
  c.str(o, 'address', 'store');
  c.str(o, 'branchCode', 'store', { nonEmpty: true });
  if (typeof o.businessDayCutoff !== 'string' || !CUTOFF_RE.test(o.businessDayCutoff)) {
    c.errors.push("store.businessDayCutoff: must be 'HH:MM' between 00:00 and 23:59");
  }
  const lines = c.array(o.receiptFooterLines, 'store.receiptFooterLines');
  lines.forEach((l, i) => {
    if (typeof l !== 'string') c.errors.push(`store.receiptFooterLines[${i}]: must be a string`);
  });
};

const checkTill = (c: Check, o: Obj, path: string): void => {
  c.str(o, 'id', path, { nonEmpty: true });
  c.str(o, 'storeId', path, { nonEmpty: true });
  c.str(o, 'name', path, { nonEmpty: true });
  c.str(o, 'min', path);
  c.str(o, 'machineSerialNo', path);
  c.str(o, 'ptuNo', path);
  c.date(o, 'ptuIssuedOn', path, true);
  c.int(o, 'invoiceSerialWidth', path, 6);
  c.strOrNull(o, 'receiptPrinterId', path);
  c.bool(o, 'active', path);
  if (o.status !== undefined) c.oneOf(o, 'status', path, TILL_STATUSES);
};

const checkPrinter = (c: Check, o: Obj, path: string): void => {
  c.str(o, 'id', path, { nonEmpty: true });
  c.str(o, 'name', path);
  c.str(o, 'host', path, { nonEmpty: true });
  c.int(o, 'port', path, 1, 65535);
  c.oneOf(o, 'width', path, [42, 48]);
};

const checkPairing = (c: Check, o: Obj, path: string): void => {
  c.str(o, 'tillId', path, { nonEmpty: true });
  c.str(o, 'codeHash', path, { nonEmpty: true });
  c.timestamp(o, 'expiresAt', path);
};

/** Validates the shared catalogue sections (everything both master-data shapes carry). */
const checkCommon = (c: Check, m: Obj): void => {
  c.int(m, 'version', '', 0);
  c.timestamp(m, 'issuedAt', '');
  checkBusiness(c, m.business);
  checkSupplier(c, m.supplier);
  checkStore(c, m.store);
  for (const e of validateTaxSettings(m.taxSettings)) c.errors.push(`taxSettings: ${e}`);

  c.list(m, 'salesCategories', ['id'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'name', p, { nonEmpty: true });
    c.int(o, 'priceLevel', p, 1, 10);
    if (o.taxClassOverride !== null) c.oneOf(o, 'taxClassOverride', p, TAX_CLASSES);
    c.int(o, 'serviceChargeBp', p, 0, 2000);
    c.int(o, 'sortOrder', p, Number.MIN_SAFE_INTEGER);
    c.bool(o, 'active', p);
  });
  const departments = c.list(m, 'departments', ['id', 'code'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'code', p, { nonEmpty: true });
    c.str(o, 'name', p, { nonEmpty: true });
  });
  const deptIds = new Set(departments.map((d) => d.id));
  c.list(m, 'plus', ['id', 'code'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'code', p, { nonEmpty: true });
    c.str(o, 'name', p, { nonEmpty: true });
    c.strOrNull(o, 'nameAlt', p);
    c.strOrNull(o, 'departmentId', p);
    if (typeof o.departmentId === 'string' && !deptIds.has(o.departmentId)) {
      c.errors.push(`${p}.departmentId: unknown department '${o.departmentId}'`);
    }
    if (!Array.isArray(o.prices)) c.errors.push(`${p}.prices: must be an array`);
    else {
      const prices = o.prices as unknown[];
      if (prices.length !== 10) c.errors.push(`${p}.prices: length must be 10`);
      prices.forEach((x, i) => {
        if (x !== null && (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0)) {
          c.errors.push(`${p}.prices[${i}]: must be null or an integer >= 0`);
        }
      });
    }
    c.oneOf(o, 'taxClass', p, TAX_CLASSES);
    c.bool(o, 'openPrice', p);
    c.bool(o, 'scPwdEligible', p);
    c.bool(o, 'active', p);
  });
  c.list(m, 'tenderTypes', ['id', 'code'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'code', p, { nonEmpty: true });
    c.str(o, 'name', p, { nonEmpty: true });
    c.oneOf(o, 'kind', p, ['cash', 'card', 'ewallet', 'other']);
    c.bool(o, 'opensDrawer', p);
    c.bool(o, 'allowsChange', p);
    c.bool(o, 'requiresReference', p);
    c.bool(o, 'active', p);
  });
  c.list(m, 'voidReasons', ['id', 'code'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'code', p, { nonEmpty: true });
    c.str(o, 'label', p, { nonEmpty: true });
    c.oneOf(o, 'kind', p, ['line-void', 'invoice-void', 'refund']);
    c.bool(o, 'active', p);
  });
  c.list(m, 'users', ['id', 'employeeNo'], (o, p) => {
    c.str(o, 'id', p, { nonEmpty: true });
    c.str(o, 'employeeNo', p, { nonEmpty: true });
    c.str(o, 'name', p, { nonEmpty: true });
    c.oneOf(o, 'role', p, ['cashier', 'supervisor', 'manager']);
    c.strOrNull(o, 'pinHash', p);
    c.bool(o, 'active', p);
  });
};

const finish = <T>(c: Check, m: unknown): Result<T> =>
  c.errors.length === 0 ? { ok: true, value: m as T } : { ok: false, errors: c.errors };

const fixRoot = (errors: string[]): string[] => errors.map((e) => e.replace(/^\.(\w+)/, '$1'));

export const validateStoreMasterData = (m: unknown): Result<StoreMasterData> => {
  const c = new Check();
  const root = c.obj(m, 'masterData');
  if (!root) return { ok: false, errors: c.errors };
  checkCommon(c, root);
  const printers = c.list(root, 'printers', ['id'], (o, p) => checkPrinter(c, o, p));
  const printerIds = new Set(printers.map((p) => p.id));
  const tills = c.list(root, 'tills', ['id', 'min'], (o, p) => {
    checkTill(c, o, p);
    if (typeof o.receiptPrinterId === 'string' && !printerIds.has(o.receiptPrinterId)) {
      c.errors.push(`${p}.receiptPrinterId: unknown printer '${o.receiptPrinterId}'`);
    }
  });
  const tillIds = new Set(tills.map((t) => t.id));
  c.list(root, 'tillPairing', [], (o, p) => {
    checkPairing(c, o, p);
    if (typeof o.tillId === 'string' && !tillIds.has(o.tillId)) {
      c.errors.push(`${p}.tillId: unknown till '${o.tillId}'`);
    }
  });
  const result = finish<StoreMasterData>(c, m);
  return result.ok ? result : { ok: false, errors: fixRoot(result.errors) };
};

export const validateMasterData = (m: unknown): Result<MasterDataSnapshot> => {
  const c = new Check();
  const root = c.obj(m, 'masterData');
  if (!root) return { ok: false, errors: c.errors };
  checkCommon(c, root);
  const till = c.obj(root.till, 'till');
  if (till) checkTill(c, till, 'till');
  if (root.receiptPrinter !== null) {
    const rp = c.obj(root.receiptPrinter, 'receiptPrinter');
    if (rp) checkPrinter(c, rp, 'receiptPrinter');
    if (rp && till && till.receiptPrinterId !== rp.id) {
      c.errors.push('receiptPrinter.id: must match till.receiptPrinterId');
    }
  } else if (till && till.receiptPrinterId !== null) {
    c.errors.push('receiptPrinter: required when till.receiptPrinterId is set');
  }
  const result = finish<MasterDataSnapshot>(c, m);
  return result.ok ? result : { ok: false, errors: fixRoot(result.errors) };
};

/** Cuts the hub's store data down to one till's snapshot. Throws UNKNOWN_TILL. */
export const tillSnapshot = (store: StoreMasterData, tillId: TillId): MasterDataSnapshot => {
  const till: TillRegistration | undefined = store.tills.find((t) => t.id === tillId);
  if (!till) throw new CoreError('UNKNOWN_TILL', `Unknown till ${tillId}`);
  const { tills: _tills, printers, tillPairing: _pairing, ...rest } = store;
  void _tills;
  void _pairing;
  const receiptPrinter = printers.find((p) => p.id === till.receiptPrinterId) ?? null;
  return structuredClone({ ...rest, till, receiptPrinter });
};

/** A till's lifecycle status; an older snapshot without `status` is read from `active`. */
export const tillStatus = (till: Pick<TillRegistration, 'active' | 'status'>): TillStatus =>
  till.status ?? (till.active ? 'active' : 'retired');
