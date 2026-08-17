import { createBrowserClient } from "@supabase/ssr";

// For use in Client Components. Uses the anon key — safe to expose, RLS
// policies (see supabase/migrations/0001_init.sql) do the real access control.
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}
