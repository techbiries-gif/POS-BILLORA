import { expect, it } from 'vitest';

it('contract resolves', async () => {
  const contract = await import('../contract/index.js');
  expect(contract).toBeDefined();
});

it('main exports start', async () => {
  const main = await import('../src/main.js');
  expect(main).toHaveProperty('start');
  expect(typeof main.start).toBe('function');
});
