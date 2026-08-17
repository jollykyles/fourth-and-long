import { NextResponse } from "next/server";
import { getEspnTeamRoster } from "@/lib/espn/client";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ leagueId: string }> }
) {
  const { leagueId } = await params;
  const body = await req.json();
  const { espnS2, swid, teamId, seasonYear } = body as {
    espnS2?: string;
    swid?: string;
    teamId?: number;
    seasonYear?: number;
  };

  if (!espnS2 || !swid || teamId === undefined) {
    return NextResponse.json(
      { error: "espnS2, swid, and teamId are all required." },
      { status: 400 }
    );
  }

  try {
    const players = await getEspnTeamRoster(
      leagueId,
      seasonYear ?? new Date().getFullYear(),
      teamId,
      { espnS2, swid }
    );
    return NextResponse.json({ players });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load that roster." },
      { status: 400 }
    );
  }
}
