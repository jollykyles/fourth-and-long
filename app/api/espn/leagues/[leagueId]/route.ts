import { NextResponse } from "next/server";
import { getEspnLeagueTeams } from "@/lib/espn/client";

// POST, not GET — espn_s2/SWID are session credentials and never belong in
// a URL (server logs, browser history, Referer headers all capture URLs).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ leagueId: string }> }
) {
  const { leagueId } = await params;
  const body = await req.json();
  const { espnS2, swid, seasonYear } = body as {
    espnS2?: string;
    swid?: string;
    seasonYear?: number;
  };

  if (!espnS2 || !swid) {
    return NextResponse.json({ error: "espnS2 and swid are both required." }, { status: 400 });
  }

  try {
    const result = await getEspnLeagueTeams(
      leagueId,
      seasonYear ?? new Date().getFullYear(),
      { espnS2, swid }
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Couldn't load that ESPN league. Check the league ID and that your cookies are current.",
      },
      { status: 400 }
    );
  }
}
