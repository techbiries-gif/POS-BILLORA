import { describe, it, expect } from 'vitest';
import * as core from '../src/core.js';

describe('Core surface exports', () => {
  it('all core value exports are defined', () => {
    // Money
    expect(typeof core.centavos).toBe('function');
    expect(typeof core.parsePesos).toBe('function');
    expect(typeof core.formatPesos).toBe('function');

    // Cart and invoice
    expect(typeof core.quoteCart).toBe('function');
    expect(typeof core.buildInvoice).toBe('function');
    expect(typeof core.settlePayments).toBe('function');
    expect(typeof core.suggestCash).toBe('function');
    expect(typeof core.formatDocumentNo).toBe('function');

    // Journal
    expect(typeof core.makeEvent).toBe('function');
    expect(typeof core.sealEvent).toBe('function');
    expect(typeof core.verifyChain).toBe('function');
    expect(typeof core.validateEvent).toBe('function');
    expect(core.GENESIS_HASH).toBeDefined();

    // State and time
    expect(typeof core.initialTillState).toBe('function');
    expect(typeof core.applyEvent).toBe('function');
    expect(typeof core.foldTillState).toBe('function');
    expect(typeof core.nextSerial).toBe('function');
    expect(typeof core.businessDateFor).toBe('function');
    expect(typeof core.assertCanSell).toBe('function');

    // Adjustments
    expect(typeof core.canVoidLine).toBe('function');
    expect(typeof core.voidInvoice).toBe('function');
    expect(typeof core.computeRefund).toBe('function');

    // Readings
    expect(typeof core.computeXReading).toBe('function');
    expect(typeof core.computeZReading).toBe('function');
    expect(typeof core.computeShiftCash).toBe('function');

    // Auth
    expect(typeof core.verifyPin).toBe('function');

    // Printing
    expect(typeof core.printDocFor).toBe('function');
    expect(typeof core.renderBytes).toBe('function');
    expect(typeof core.renderText).toBe('function');

    // Errors
    expect(core.CoreError).toBeDefined();

    // Added beyond plan
    expect(typeof core.validateMasterData).toBe('function');
    expect(core.EVENT_TYPES).toBeDefined();
    expect(typeof core.add).toBe('function');
    expect(typeof core.sub).toBe('function');
    expect(typeof core.sum).toBe('function');
    expect(core.ZERO).toBeDefined();
  });
});
