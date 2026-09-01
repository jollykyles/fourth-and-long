import { NextResponse } from "next/server";
import { refreshOdds } from "@/lib/odds/refreshOdds";

// Free-tier budget (see .github/workflows/refresh-odds.yml for the exact
// schedule and math): The Odds API's Starter tier is 500 credits/month,
// cost = markets x regional-equivalent. markets=spreads,totals,
// bookmakers=draftkings (1 bookmaker = 1 regional-equivalent) = 2
// credits/call. Scheduled hourly, 7am-10pm ET, Thu/Sun/Mon only (the
// actual NFL slate — no point burning credits on days with no games) —
// roughly 390 credits/month, leaving real margin.
export const maxDuration = 30;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "ODDS_API_KEY is not configured." }, { status: 500 });
  }

  try {
    const result = await refreshOdds(apiKey);
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Odds refresh failed." }, { status: 500 });
  }
}
