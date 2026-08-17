import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Disconnects a league. RLS ("own leagues") already restricts this to rows
// the signed-in user owns, so no extra user_id filter is needed here.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { error } = await supabase.from("leagues").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
