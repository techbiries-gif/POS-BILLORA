/** The store master for the whole-system e2e day: core's sample master plus a P1,000 PLU. */
import { centavos, pairingCodeHash, validateStoreMasterData } from '@pos-base/core';
import type { Plu, StoreMasterData } from '@pos-base/core';
import { sampleStoreMaster } from '@pos-base/core/testing';

/** XXXXX-XXXXX like every real code: the till's pairing screen only enables Pair for 11 characters. */
export const SYSTEM_PAIRING_CODE = '7K3M9-QXA2B';

export interface SystemMaster {
  master: StoreMasterData;
  /** Clear-text pairing code for till-1 (its hash is in `master.tillPairing`). */
  pairingCode: string;
  tillId: 'till-1';
  storeId: 'store-1';
  businessId: 'biz-1';
  cashier: { id: 'user-1001'; employeeNo: '1001'; name: 'Ana Cruz'; pin: '2580' };
  supervisor: { id: 'user-2001'; employeeNo: '2001'; name: 'Ben Santos'; pin: '1470' };
  manager: { id: 'user-3001'; employeeNo: '3001'; name: 'Carla Reyes'; pin: '3690' };
  /** DINE IN has a 10% service charge (level 1), TAKE OUT none (level 2). */
  categories: { dineIn: 'cat-dine-in'; takeOut: 'cat-take-out' };
  /** A PLU priced exactly P1,000.00 VAT-inclusive for the whole-bill senior sale (due 714.28). */
  feastPluCode: 'FEAST';
}

export const systemMaster = (opts: { printerHost: string; printerPort: number }): SystemMaster => {
  const master = sampleStoreMaster();
  master.version = 1;
  const prices = Array.from({ length: 10 }, (_, i) => (i < 2 ? centavos(100000) : null));
  const feast: Plu = {
    id: 'plu-feast',
    code: 'FEAST',
    name: 'Family Feast',
    nameAlt: null,
    departmentId: null,
    prices,
    taxClass: 'vatable',
    openPrice: false,
    scPwdEligible: true,
    active: true,
  };
  master.plus.push(feast);
  const printer = master.printers[0];
  if (printer === undefined) throw new Error('sample master has no printer');
  printer.host = opts.printerHost;
  printer.port = opts.printerPort;
  master.tillPairing = [
    {
      tillId: 'till-1',
      codeHash: pairingCodeHash(SYSTEM_PAIRING_CODE),
      expiresAt: '2099-01-01T00:00:00.000+08:00',
    },
  ];
  const checked = validateStoreMasterData(master);
  if (!checked.ok) throw new Error(`system master invalid: ${checked.errors.join('; ')}`);
  return {
    master,
    pairingCode: SYSTEM_PAIRING_CODE,
    tillId: 'till-1',
    storeId: 'store-1',
    businessId: 'biz-1',
    cashier: { id: 'user-1001', employeeNo: '1001', name: 'Ana Cruz', pin: '2580' },
    supervisor: { id: 'user-2001', employeeNo: '2001', name: 'Ben Santos', pin: '1470' },
    manager: { id: 'user-3001', employeeNo: '3001', name: 'Carla Reyes', pin: '3690' },
    categories: { dineIn: 'cat-dine-in', takeOut: 'cat-take-out' },
    feastPluCode: 'FEAST',
  };
};
