import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { logEspnAction } from "@/lib/audit/logEspnAction";

interface AuditLogBody {
  actor?: "user" | "autopilot";
  espnLeagueId?: string;
  espnTeamId?: number;
  action?: string;
  requestPayload?: unknown;
  resultStatus?: "success" | "error";
  responsePayload?: unknown;
  errorMessage?: string;
}

// Bearer-token-authed, server-writes-only (see supabase/migrations/0013 —
// no client-side insert/update/delete policy exists on audit_log at all;
// this route, using the service-role client, is the only writer). Called
// from SyncedRosterPlan.tsx's executeLineupItems after every attempted
// ESPN write, success or failure — that write itself goes straight from
// the browser to ESPN and never touches this backend, so without this
// separate call there would be no durable record of it at all.
//
// league_id (our internal uuid) is looked up from espnLeagueId/espnTeamId
// server-side rather than trusted from the client, but its absence isn't
// fatal — the row still records fully via the denormalized espn_league_id/
// espn_team_id columns even if this user hasn't gone through either
// connect flow for this team.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as AuditLogBody | null;
  if (!body?.espnLeagueId || body.espnTeamId === undefined || !body.action || !body.requestPayload || !body.resultStatus) {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: league } = await admin
    .from("leagues")
    .select("id")
    .eq("user_id", authed.userId)
    .eq("platform", "espn")
    .eq("espn_league_id", body.espnLeagueId)
    .eq("espn_team_id", body.espnTeamId)
    .maybeSingle();

  const logged = await logEspnAction({
    userId: authed.userId,
    actor: body.actor ?? "user",
    leagueId: league?.id ?? null,
    espnLeagueId: body.espnLeagueId,
    espnTeamId: body.espnTeamId,
    action: body.action,
    requestPayload: body.requestPayload,
    resultStatus: body.resultStatus,
    responsePayload: body.responsePayload,
    errorMessage: body.errorMessage,
  });

  // Unlike a route that logs a write it already performed, this route's
  // entire job IS the log write — silently returning ok:true on a failed
  // insert would tell the extension an audit row exists when it doesn't,
  // defeating the evidentiary purpose this table exists for.
  if (!logged) return NextResponse.json({ error: "Couldn't record this action." }, { status: 500 });
  return NextResponse.json({ ok: true });
}
