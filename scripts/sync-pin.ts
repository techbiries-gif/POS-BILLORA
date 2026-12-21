// Copies packages/core/src/auth/pin.ts to supabase/functions/_shared/pin.ts.
// Usage: node --experimental-strip-types scripts/sync-pin.ts [--check]
import { copyFileSync, existsSync, readFileSync } from 'node:fs';

const source = new URL('../packages/core/src/auth/pin.ts', import.meta.url);
const target = new URL('../supabase/functions/_shared/pin.ts', import.meta.url);

if (process.argv.includes('--check')) {
  const same = existsSync(target) && readFileSync(source).equals(readFileSync(target));
  if (!same) {
    console.error(
      'supabase/functions/_shared/pin.ts differs from packages/core/src/auth/pin.ts. Run: pnpm sync-pin',
    );
    process.exit(1);
  }
  console.log('pin.ts is in sync');
} else {
  copyFileSync(source, target);
  console.log('copied packages/core/src/auth/pin.ts -> supabase/functions/_shared/pin.ts');
}
