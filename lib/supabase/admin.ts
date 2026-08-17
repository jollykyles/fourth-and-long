import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";

// Service-role client — bypasses RLS entirely. Only ever used from cron
// routes and webhook handlers, gated by their own auth (cron secret /
// webhook signature verification), never from anything a browser can reach.
// The `server-only` import makes accidentally bundling this into a Client
// Component a build-time error, not a runtime leak.
export function createAdminClient() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}
