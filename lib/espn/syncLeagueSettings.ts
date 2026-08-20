import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { EspnLeagueSettingsSummary } from "@/lib/espn/client";

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

// Best-effort, same shape as lib/audit/logEspnAction.ts's doc comment: a
// settings-cache write failing must never surface as if the roster read
// itself failed, so this catches its own errors rather than letting a
// caller's try/catch treat a cache miss as a real problem.
//
// Cheap to call on every roster read (see app/api/leagues/[id]/roster/
// route.ts) because it no-ops unless the cached snapshot is missing or
// >24h old — the settings summary itself costs no extra ESPN fetch either
// way, since getEspnTeamRosterDetailed already requests the mSettings view
// for other fields.
export async function syncLeagueSettingsIfStale(
  admin: ReturnType<typeof createAdminClient>,
  leagueRowId: string,
  settingsSyncedAt: string | null,
  settings: EspnLeagueSettingsSummary
): Promise<void> {
  if (settingsSyncedAt) {
    const age = Date.now() - new Date(settingsSyncedAt).getTime();
    if (age < STALE_AFTER_MS) return;
  }
  try {
    await admin
      .from("leagues")
      .update({
        waiver_type: settings.waiverType,
        acquisition_budget: settings.acquisitionBudget,
        waiver_process_days: settings.waiverProcessDays,
        waiver_process_hour: settings.waiverProcessHour,
        ir_slot_enabled: settings.irSlotEnabled,
        flex_slot_enabled: settings.flexSlotEnabled,
        lineup_slot_counts: settings.lineupSlotCounts,
        settings_synced_at: new Date().toISOString(),
      })
      .eq("id", leagueRowId);
  } catch {
    // Best-effort — see doc comment above.
  }
}
