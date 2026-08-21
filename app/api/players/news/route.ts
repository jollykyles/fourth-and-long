import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { getPlayerNews } from "@/lib/espn/news";

// Free, no league scoping — ESPN's player-news endpoint needs no session
// cookie at all (confirmed via a real capture) and isn't specific to any
// one league, just a batch of ESPN player ids. Still gated on being
// signed in, matching every other route in this app, even though the
// underlying ESPN call itself is public.
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const espnPlayerIds = searchParams
    .getAll("playerId")
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n));
  if (espnPlayerIds.length === 0) {
    return NextResponse.json({ error: "At least one playerId is required." }, { status: 400 });
  }

  try {
    const items = await getPlayerNews(espnPlayerIds);
    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load player news." },
      { status: 500 }
    );
  }
}
