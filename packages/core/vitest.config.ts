import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      thresholds: {
        'src/money/**': { lines: 95 },
        'src/tax/**': { lines: 95 },
        'src/readings/**': { lines: 95 },
      },
    },
  },
});
