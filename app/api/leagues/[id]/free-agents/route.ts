import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getEspnFreeAgents } from "@/lib/espn/freeAgents";

// Free-agent browse — no paywall, matching the established precedent that
// browsing/viewing is free and only executing (POST .../waiver-claim)
// costs money. Mirrors the extension's own Free Agents tab, which is
// likewise unlocked regardless of Auto-Pilot entitlement.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const position = searchParams.get("position");
  const scoringPeriodId = searchParams.get("scoringPeriodId");
  if (!position || !scoringPeriodId) {
    return NextResponse.json({ error: "Missing position or scoringPeriodId." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: league, error } = await admin
    .from("leagues")
    .select("*")
    .eq("id", id)
    .eq("user_id", authed.userId)
    .single();
  if (error || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }
  if (league.platform !== "espn") {
    return NextResponse.json({ error: "Free agents aren't supported for Sleeper leagues yet." }, { status: 400 });
  }

  try {
    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    const players = await getEspnFreeAgents(
      league.espn_league_id,
      Number(league.season),
      Number(scoringPeriodId),
      Number(position),
      auth
    );
    // A just-claimed player should stop showing as available on the very
    // next browse, not until a hard page refresh — never safe to cache.
    return NextResponse.json({ players }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load free agents." },
      { status: 500 }
    );
  }
}
