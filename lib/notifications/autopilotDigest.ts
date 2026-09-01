import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/notifications/resend";

// Only real, executed (or attempted) actions — deliberately excludes
// autopilot_sweep (a "nothing to do" marker, logged even on a quiet run)
// and autopilot_waiver_advisory (a real decision that was found but
// skipped, e.g. FAAB budget exhausted) from a first version of this
// digest. Both are legitimate things a user might want to know about
// eventually, but starting narrow — only what Auto-Pilot actually DID —
// keeps the very first version of this email unambiguous.
const REAL_ACTION_TYPES = ["autopilot_lineup_swap", "autopilot_lineup_fill", "autopilot_lineup_ir", "autopilot_waiver_claim"];

const ACTION_LABEL: Record<string, string> = {
  autopilot_lineup_swap: "Lineup swap",
  autopilot_lineup_fill: "Filled empty slot",
  autopilot_lineup_ir: "Moved to IR",
  autopilot_waiver_claim: "Waiver claim",
};

interface AuditEntry {
  league_id: string | null;
  action: string;
  result_status: "success" | "error";
  request_payload: unknown;
  error_message: string | null;
  created_at: string;
}

function payloadString(payload: unknown, key: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

// Waiver claims carry addName/dropName/reason directly on request_payload
// (lib/autopilot/executeAutopilotForLeague.ts); lineup actions carry only
// `reason`, but that text already names both players inline (confirmed
// against real audit_log rows — e.g. "DeVonta Smith projected 14.8 pts vs
// Garrett Wilson's 14.7 pts this week"), so no separate player-name
// resolution is needed for either case.
function describeEntry(entry: AuditEntry): string {
  const reason = payloadString(entry.request_payload, "reason");
  if (entry.action === "autopilot_waiver_claim") {
    const addName = payloadString(entry.request_payload, "addName");
    const dropName = payloadString(entry.request_payload, "dropName");
    const move = addName && dropName ? `Claimed ${addName}, dropped ${dropName}` : "Waiver claim";
    if (entry.result_status === "error") {
      return `${move} — didn't go through: ${entry.error_message ?? "ESPN rejected it."}`;
    }
    return reason ? `${move} — ${reason}` : move;
  }
  const move = ACTION_LABEL[entry.action] ?? entry.action;
  // A lineup swap/fill/IR row logs result_status: "error" both when ESPN
  // rejected the transaction outright and when it went isPending instead
  // of applying (see executeAutopilotForLeague.ts) — either way, the
  // roster did NOT end up in the state `reason` describes. Surfacing that
  // plainly here matters more for these than for a waiver claim: a missed
  // swap can mean a real player sits benched for that week's actual games,
  // not just a claim retried later.
  if (entry.result_status === "error") {
    return `${move} — didn't go through: ${entry.error_message ?? "ESPN rejected it."}`;
  }
  return reason ?? move;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export interface AutopilotDigestResult {
  usersChecked: number;
  emailsSent: number;
}

// Runs once daily, shortly after app/api/cron/autopilot-run/route.ts's own
// sweep (see .github/workflows/send-autopilot-digest.yml) — reports the
// prior 24h of real Auto-Pilot activity per user, across every
// Auto-Pilot-enabled league they have. Silent (no email at all) for a
// user with nothing to report, on purpose — this is meant to feel like a
// real update, not routine noise.
export async function sendAutopilotDigests(): Promise<AutopilotDigestResult> {
  const admin = createAdminClient();

  const { data: leagues, error: leaguesErr } = await admin
    .from("leagues")
    .select("id, user_id, league_name, team_name")
    .eq("autopilot_enabled", true);
  if (leaguesErr) throw new Error(`Couldn't load Auto-Pilot leagues: ${leaguesErr.message}`);
  if (!leagues || leagues.length === 0) return { usersChecked: 0, emailsSent: 0 };

  const userIds = [...new Set(leagues.map((l) => l.user_id))];
  const { data: profiles, error: profilesErr } = await admin
    .from("profiles")
    .select("id, email")
    .in("id", userIds)
    .eq("digest_emails_enabled", true);
  if (profilesErr) throw new Error(`Couldn't load profiles: ${profilesErr.message}`);

  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  let emailsSent = 0;

  for (const profile of profiles ?? []) {
    const myLeagues = leagues.filter((l) => l.user_id === profile.id);
    const leagueIds = myLeagues.map((l) => l.id);
    const leagueNameById = new Map(myLeagues.map((l) => [l.id, l.team_name ?? l.league_name]));

    const { data: entries, error: entriesErr } = await admin
      .from("audit_log")
      .select("league_id, action, result_status, request_payload, error_message, created_at")
      .eq("user_id", profile.id)
      .eq("actor", "autopilot")
      .in("action", REAL_ACTION_TYPES)
      .in("league_id", leagueIds)
      .gte("created_at", cutoffIso)
      .order("created_at", { ascending: true });
    if (entriesErr) {
      console.error(`sendAutopilotDigests: couldn't load activity for user ${profile.id}`, entriesErr.message);
      continue;
    }
    if (!entries || entries.length === 0) continue;

    const byLeague = new Map<string, AuditEntry[]>();
    for (const entry of entries as AuditEntry[]) {
      const key = entry.league_id ?? "unknown";
      byLeague.set(key, [...(byLeague.get(key) ?? []), entry]);
    }

    const sections = [...byLeague.entries()].map(([leagueId, leagueEntries]) => {
      const name = leagueNameById.get(leagueId) ?? "Your team";
      const lines = leagueEntries.map((e) => `  - ${describeEntry(e)}`).join("\n");
      return `${name}\n${lines}`;
    });

    const today = formatDate(new Date().toISOString());
    const text = `Here's what Auto-Pilot did for you in the last 24 hours:\n\n${sections.join(
      "\n\n"
    )}\n\n— 4th & Long\n\nDon't want these emails? Manage this in Account settings: https://4thandlong.gg/account`;

    try {
      await sendEmail({ to: profile.email, subject: `Your Auto-Pilot summary — ${today}`, text });
      emailsSent++;
    } catch (err) {
      console.error(`sendAutopilotDigests: send failed for user ${profile.id}`, err);
    }
  }

  return { usersChecked: (profiles ?? []).length, emailsSent };
}
