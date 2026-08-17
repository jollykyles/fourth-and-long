import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { hashExtensionToken } from "@/lib/auth/resolveAuthedUser";

// Called from the web app (cookie-authed), never from the extension itself
// — this is the mint step of the auth bridge described in the plan: the web
// app calls this after a real login, then hands the returned token to the
// extension via chrome.runtime.sendMessage (externally_connectable). Only
// the hash is ever persisted; the plaintext is returned exactly once, here.
export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashExtensionToken(token);

  const { error } = await supabase.from("extension_tokens").insert({
    user_id: user.id,
    token_hash: tokenHash,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ token, email: user.email });
}
