import "server-only";
import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export function hashExtensionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Two ways a request can prove who it's for: the web app's cookie-based
// Supabase session (interactive browser use), or an extension bearer token
// (long-lived, for the Manifest V3 background service worker — see
// supabase/migrations/0004_extension_tokens.sql for why a separate token
// instead of passing the Supabase session along). Bearer is checked first
// since it's the cheaper lookup and the extension never sends our cookies
// anyway (different origin).
export async function resolveAuthedUser(req: Request): Promise<{ userId: string } | null> {
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) return null;

    const admin = createAdminClient();
    const tokenHash = hashExtensionToken(token);
    const { data } = await admin
      .from("extension_tokens")
      .select("id, user_id")
      .eq("token_hash", tokenHash)
      .is("revoked_at", null)
      .maybeSingle();

    if (!data) return null;

    // Best-effort — a failed update here shouldn't fail the request itself.
    admin
      .from("extension_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", data.id)
      .then(() => {});

    return { userId: data.user_id };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? { userId: user.id } : null;
}
