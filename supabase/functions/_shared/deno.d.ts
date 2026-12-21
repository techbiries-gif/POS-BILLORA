// Minimal ambient declarations so Edge Function entry points typecheck under Node's tsc.
// The real Deno runtime provides these; this file is not shipped.
declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
  env: { get(name: string): string | undefined };
};

declare module 'npm:@supabase/supabase-js@2' {
  export * from '@supabase/supabase-js';
}
