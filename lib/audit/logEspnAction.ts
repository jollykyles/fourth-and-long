import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Shared insert helper for the audit_log table (supabase/migrations/0013_
// audit_log.sql) — extracted so app/api/extension/audit-log/route.ts (the
// extension's writes, which never touch this backend directly and so need
// a separate logging call) and app/api/leagues/[id]/lineup/route.ts (a
// dashboard-triggered write, which happens IN this backend already) don't
// each duplicate the insert shape.
export interface EspnActionLogParams {
  userId: string;
  actor: "user" | "autopilot";
  leagueId: string | null;
  espnLeagueId: string;
  espnTeamId: number;
  action: string;
  requestPayload: unknown;
  resultStatus: "success" | "error";
  responsePayload?: unknown;
  errorMessage?: string;
}

// Never throws — but DOES return whether the insert actually succeeded,
// rather than a bare void, because the two callers need different reactions
// to a failure here. app/api/leagues/[id]/lineup/route.ts logs a write it
// already performed; a logging hiccup there shouldn't fail a response about
// an ESPN action that already genuinely succeeded. But
// app/api/extension/audit-log/route.ts exists ONLY to record an event — for
// that caller, a silent insert failure would mean returning {ok:true} to
// the extension while no durable row was actually written, quietly
// defeating the evidentiary purpose this table was built for (see
// supabase/migrations/0013_audit_log.sql). Returning a boolean lets each
// caller decide, instead of this helper deciding for both of them.
export async function logEspnAction(params: EspnActionLogParams): Promise<boolean> {
  const admin = createAdminClient();
  const { error } = await admin.from("audit_log").insert({
    user_id: params.userId,
    actor: params.actor,
    league_id: params.leagueId,
    espn_league_id: params.espnLeagueId,
    espn_team_id: params.espnTeamId,
    action: params.action,
    request_payload: params.requestPayload,
    result_status: params.resultStatus,
    response_payload: params.responsePayload ?? null,
    error_message: params.errorMessage ?? null,
  });

  if (error) {
    console.error("audit_log insert failed:", error.message);
    return false;
  }
  return true;
}
