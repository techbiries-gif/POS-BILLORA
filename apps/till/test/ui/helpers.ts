import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../..');

export const tokensCssPath = resolve(root, '../../packages/daylight/tokens.css');
export const uiCssPath = resolve(root, 'src/ui/ui.css');

/** Inject the real stylesheets into the jsdom document so computed styles reflect them. */
export function injectStyles(): void {
  const style = document.createElement('style');
  style.setAttribute('data-test-styles', '');
  style.textContent = readFileSync(tokensCssPath, 'utf8') + '\n' + readFileSync(uiCssPath, 'utf8');
  document.head.appendChild(style);
}

export function px(value: string): number {
  const m = /^(\d+(?:\.\d+)?)px$/.exec(value.trim());
  if (!m) throw new Error(`not a px value: "${value}"`);
  return Number(m[1]);
}
