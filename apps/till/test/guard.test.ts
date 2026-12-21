import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const FORBIDDEN_PATTERNS = [
  '@pos-base/core',
  'Math.round',
  'Math.floor',
  'Math.trunc',
  'toFixed(',
  '* 0.',
  '/ 1.12',
  '* 100',
  '/ 100',
  'bcrypt',
];

function getAllFiles(dir: string, exclude: Set<string> = new Set()): string[] {
  const files: string[] = [];
  const items = readdirSync(dir);

  for (const item of items) {
    const path = join(dir, item);
    const stat = statSync(path);

    if (stat.isDirectory()) {
      files.push(...getAllFiles(path, exclude));
    } else if ((item.endsWith('.ts') || item.endsWith('.tsx')) && !exclude.has(item)) {
      files.push(path);
    }
  }

  return files;
}

describe('Guard: forbidden patterns in src/', () => {
  it('no src file (except core.ts and contracts.ts) contains forbidden patterns', () => {
    const srcDir = join(__dirname, '../src');
    const exclude = new Set(['core.ts', 'contracts.ts']);
    const files = getAllFiles(srcDir, exclude);

    const violations: Array<{ file: string; pattern: string; line: number; content: string }> = [];

    for (const file of files) {
      const content = readFileSync(file, 'utf-8');
      const lines = content.split('\n');

      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx];
        if (line === undefined) continue;
        for (const pattern of FORBIDDEN_PATTERNS) {
          if (line.includes(pattern)) {
            violations.push({
              file: file.replace(srcDir, 'src'),
              pattern,
              line: lineIdx + 1,
              content: line.trim(),
            });
          }
        }
      }
    }

    if (violations.length > 0) {
      const message = violations
        .map((v) => `${v.file}:${v.line} contains "${v.pattern}": ${v.content}`)
        .join('\n');
      throw new Error(`Guard violations:\n${message}`);
    }

    expect(violations).toHaveLength(0);
  });
});

describe('Guard: server packages', () => {
  const srcDir = join(__dirname, '../src');
  const SPEC = /['"](@pos-base\/(?:hub|print-helper)[^'"]*)['"]/g;

  it('only src/contracts.ts imports the hub / print-helper packages, and only their /contract entries', () => {
    const found: Array<{ file: string; spec: string }> = [];
    for (const file of getAllFiles(srcDir)) {
      const content = readFileSync(file, 'utf-8');
      for (const m of content.matchAll(SPEC)) {
        found.push({ file: file.replace(srcDir, 'src'), spec: m[1] ?? '' });
      }
    }
    const allowed = new Set(['@pos-base/hub/contract', '@pos-base/print-helper/contract']);
    expect(found.filter((f) => !allowed.has(f.spec))).toEqual([]); // e.g. the hub root is the Node server
    expect(found.filter((f) => f.file !== 'src/contracts.ts')).toEqual([]);
    expect(new Set(found.map((f) => f.spec))).toEqual(allowed);
  });

  it('src/contracts.ts defines no schema of its own', () => {
    const content = readFileSync(join(srcDir, 'contracts.ts'), 'utf-8');
    expect(content).not.toMatch(/\bz\./);
    expect(content).not.toMatch(/from 'zod'/);
  });
});
