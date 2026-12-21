import { start } from './main.js';

// No top-level await: the single-file build is CommonJS.
start().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
