import "server-only";
import { buildEspnCookieHeader, type EspnAuth } from "@/lib/espn/client";

// ESPN's league-wide "Recent Activity" feed — a genuinely different host
// (lm-api-communication, not lm-api-reads/-writes) and endpoint from
// everything else this project calls. Confirmed against a real captured
// browse of that page: filterable by date range, activity type, and
// team/member, all via the same X-Fantasy-Filter header pattern already
// used for free-agent search, not query params.
//
// messageTypeId is ESPN's own enum for what kind of event a message is.
// Only decoded here to the extent a real capture actually confirmed it —
// see EspnActivityMessageType below for exactly which ones and how they
// were confirmed. Everything else stays a raw numeric id rather than a
// guessed label.
const COMMUNICATION_BASE_URL = "https://lm-api-communication.fantasy.espn.com/apis/v3/games/ffl";

// Confirmed via real captures correlated against actions this project
// itself just took and watched show up here:
//  - 178: a player ADD (targetId = player, to = team gaining them) —
//    matched twice, once against this project's own FREEAGENT add and
//    once against a WAIVER add.
//  - 179: a player DROP (targetId = player, to = team dropping them) —
//    matched twice the same way, paired with a 178 in the same topic for
//    an add+drop transaction.
//  - 180: a waiver claim actually processing — author is literally
//    "NightlyLeagueUpdateTaskProcessor" (ESPN's own automated task, not a
//    real user), confirmed present for a league-wide event, not scoped to
//    just this project's own team.
// A few other ids (139-143, 239) were also observed but their exact
// semantics weren't confirmed against a known real action — those stay
// unlabeled ("other") rather than guessed at.
export const CONFIRMED_MESSAGE_TYPE_LABELS: Record<number, string> = {
  178: "add",
  179: "drop",
  180: "waiver processed",
};

interface EspnActivityMessage {
  messageTypeId: number;
  targetId?: number;
  to?: number;
  from?: number;
  date: number;
  author?: string;
}

interface EspnActivityTopic {
  id: string;
  date: number;
  type: string;
  author?: string;
  messages: EspnActivityMessage[];
}

interface EspnActivityResponse {
  topics: EspnActivityTopic[];
}

export interface LeagueActivityEntry {
  topicId: string;
  date: string; // ISO
  type: string;
  messageTypeId: number;
  label: string | null; // CONFIRMED_MESSAGE_TYPE_LABELS lookup, null if unrecognized
  espnPlayerId: number | null;
  toTeamId: number | null;
  fromTeamId: number | null;
  isSystemGenerated: boolean; // author is an ESPN task processor, not a real member
}

// Verbatim from a real captured request — the two filter fields that
// actually vary (date range, message-to/from) are parameters; everything
// else (filterType, filterExcludeMessageTypeIds, limit, sort) is kept
// exactly as captured rather than guessed at for a different combination.
function buildActivityFilter(startDateMs: number, endDateMs: number, teamOrMemberId: number | null, limit: number): string {
  return JSON.stringify({
    topics: {
      filterDateRange: { value: startDateMs, additionalValue: endDateMs },
      filterExcludeMessageTypeIds: { value: [106, 202, 232, 184, 183, 229, 228, 227, 230, 231, 286, 188] },
      filterIncludeMessageTypeIds: null,
      filterMessageToAndFromIds: teamOrMemberId !== null ? { value: [teamOrMemberId] } : null,
      filterType: { value: ["ACTIVITY_SETTINGS", "ACTIVITY_TRANSACTIONS", "MSG_BOARD", "NOTE", "POLL", "ACTIVITY_STATUS", "ACTIVITY_SCHEDULE"] },
      limit,
      limitPerMessageSet: { value: limit },
      offset: 0,
      sortFor: { sortPriority: 2, sortAsc: false },
      sortMessageDate: { sortPriority: 1, sortAsc: false },
    },
  });
}

export async function getEspnLeagueActivity(
  leagueId: string,
  seasonYear: number,
  auth: EspnAuth,
  options: { startDateMs: number; endDateMs: number; teamOrMemberId?: number | null; limit?: number }
): Promise<LeagueActivityEntry[]> {
  const platformVersion = process.env.ESPN_PLATFORM_VERSION;
  if (!platformVersion) throw new Error("ESPN_PLATFORM_VERSION is not configured.");

  const url = `${COMMUNICATION_BASE_URL}/seasons/${seasonYear}/segments/0/leagues/${leagueId}/communication/?view=kona_league_communication&platformVersion=${platformVersion}`;
  const res = await fetch(url, {
    cache: "no-store",
    headers: {
      Cookie: buildEspnCookieHeader(auth),
      "x-fantasy-filter": buildActivityFilter(
        options.startDateMs,
        options.endDateMs,
        options.teamOrMemberId ?? null,
        options.limit ?? 25
      ),
      "x-fantasy-platform": "espn-fantasy-web",
      "x-fantasy-source": "kona",
    },
  });
  if (!res.ok) throw new Error(`ESPN league-activity fetch failed: ${res.status}`);
  const data = (await res.json()) as EspnActivityResponse;

  const entries: LeagueActivityEntry[] = [];
  for (const topic of data.topics ?? []) {
    for (const message of topic.messages ?? []) {
      const label = CONFIRMED_MESSAGE_TYPE_LABELS[message.messageTypeId] ?? null;
      // to/from is NOT reliably a team id across every messageTypeId —
      // confirmed live: type 111 puts an epoch-millisecond timestamp (a
      // draft-date change) in this same field, which a blind `>= 0` check
      // happily accepted as a "team id" and then failed to resolve into
      // nonsense like "Team #1787001300000". Only trusted as a team id for
      // the message types this file has actually confirmed the shape of.
      entries.push({
        topicId: topic.id,
        date: new Date(message.date).toISOString(),
        type: topic.type,
        messageTypeId: message.messageTypeId,
        label,
        espnPlayerId: message.targetId ?? null,
        toTeamId: label !== null && message.to !== undefined && message.to >= 0 ? message.to : null,
        fromTeamId: label !== null && message.from !== undefined && message.from >= 0 ? message.from : null,
        // Falls back to the topic's own author when a message doesn't
        // carry one itself (confirmed happening on a real response) —
        // and to "not system-generated" (the safer default) if neither
        // does, rather than throwing on a shape this hasn't seen before.
        isSystemGenerated: !(message.author ?? topic.author ?? "{").startsWith("{"),
      });
    }
  }
  return entries;
}
