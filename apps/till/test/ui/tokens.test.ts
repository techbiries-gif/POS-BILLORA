import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { tokensCssPath } from './helpers';

const EXPECTED: Record<string, string> = {
  '--dl-bg': '#fbfaf7',
  '--dl-surface': '#ffffff',
  '--dl-surface-2': '#f3f1ec',
  '--dl-text': '#1d2320',
  '--dl-muted': '#55605a',
  '--dl-border': '#e2ded6',
  '--dl-accent': '#11705a',
  '--dl-accent-contrast': '#ffffff',
  '--dl-danger': '#b3261e',
  '--dl-warning': '#8a5a00',
  '--dl-warning-bg': '#fff4dc',
  '--dl-focus': '#11705a',
  '--dl-radius': '6px',
  '--dl-font-sans': "'Public Sans', system-ui, sans-serif",
  '--dl-font-display': "'Bricolage Grotesque', var(--dl-font-sans)",
  '--dl-font-mono': "'JetBrains Mono', ui-monospace, monospace",
};

describe('daylight tokens.css', () => {
  const css = readFileSync(tokensCssPath, 'utf8');
  for (const [name, value] of Object.entries(EXPECTED)) {
    it(`defines ${name}`, () => {
      const m = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css);
      expect(m, `${name} missing`).not.toBeNull();
      expect(m?.[1]?.trim()).toBe(value);
    });
  }
});
