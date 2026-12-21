import { describe, it, expect, beforeAll } from 'vitest';
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '../../..');

describe('Core purity rules (no I/O, clock, randomness)', () => {
  let eslint: ESLint;

  beforeAll(async () => {
    eslint = new ESLint({ cwd: repoRoot });
  });

  it('should error on Date.now() in core', async () => {
    const code = 'export const x = Date.now();';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBe(1);
  });

  it('should error on crypto.subtle in core src but not in src/auth/pin.ts', async () => {
    const code = 'const digest = await crypto.subtle.digest("SHA-256", new Uint8Array());';
    const resultsGeneral = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/crypto-use.ts'),
    });
    const errorsGeneral = (resultsGeneral[0]?.messages ?? []).filter((m) =>
      m.ruleId?.includes('no-restricted'),
    );
    expect(errorsGeneral.length).toBe(1);

    const resultsPin = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/auth/pin.ts'),
    });
    const errorsPin = (resultsPin[0]?.messages ?? []).filter((m) =>
      m.ruleId?.includes('no-restricted'),
    );
    expect(errorsPin.length).toBe(0);
  });

  it('should error on Math.random() in core', async () => {
    const code = 'const r = Math.random();';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBe(1);
  });

  it('should error on new Date() with no args, but allow with args', async () => {
    const codeNoArgs = 'const d = new Date();';
    const resultsNoArgs = await eslint.lintText(codeNoArgs, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errorsNoArgs = (resultsNoArgs[0]?.messages ?? []).filter((m) =>
      m.ruleId?.includes('no-restricted'),
    );
    expect(errorsNoArgs.length).toBe(1);

    const codeWithArgs = 'const d = new Date("2026-12-05");';
    const resultsWithArgs = await eslint.lintText(codeWithArgs, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errorsWithArgs = (resultsWithArgs[0]?.messages ?? []).filter((m) =>
      m.ruleId?.includes('no-restricted'),
    );
    expect(errorsWithArgs.length).toBe(0);
  });

  it('should error on node: imports like fs', async () => {
    const code = 'import fs from "node:fs";';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  it('should error on numeric literal 0.12 in core', async () => {
    const code = 'const amount = 100 * 0.12;';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBe(1);
  });

  it('should error on window in core', async () => {
    const code = 'const w = window;';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  it('should error on crypto.randomUUID() in core', async () => {
    const code = 'export const id = crypto.randomUUID();';
    const results = await eslint.lintText(code, {
      filePath: join(repoRoot, 'packages/core/src/foo.ts'),
    });
    const errors = (results[0]?.messages ?? []).filter((m) => m.ruleId?.includes('no-restricted'));
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });
});
