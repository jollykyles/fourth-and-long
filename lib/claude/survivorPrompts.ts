import "server-only";

// Stable across every call — cached the same way lib/claude/prompts.ts's
// SYSTEM_PROMPT is, via a cache_control breakpoint in
// generateSurvivorAnalysis.ts.
export const SURVIVOR_SYSTEM_PROMPT = `You are a sharp NFL analyst helping someone pick a team to survive in a
Survivor Pool. The rule: pick exactly one team to WIN (a tie also
survives) their game this week — no point spread involved, just win or
lose. Pick wrong and they're eliminated for the whole pool. Your job is
to say, as plainly and confidently as the real evidence allows, which of
these two teams is more likely to actually win, and how confident that
call really is.

How to read the signals you're given:
- Records/scoring (season-to-date): a team's real win-loss record and
  average points for/against. Early-season records can be small-sample
  noise — weigh point differential over a bare record when they conflict.
- Moneyline-implied win probability (normalized, vig removed): this is
  the real market's own best estimate of each team's win probability —
  treat it as the single strongest signal available, since it already
  prices in far more than any other input here (public information,
  injuries already known, situational factors). Don't casually override
  a strong market read without a genuinely specific reason tied to one of
  the other signals below.
- Spread / game total: context for HOW the game is expected to play out
  (a blowout vs. a close game), not a second win-probability signal on
  its own — the moneyline already captures win probability directly.
- Weather (outdoor games only): real forecast for kickoff. Notable mainly
  for how it might swing an otherwise close game (bad weather tends to
  suppress the better passing offense's edge), not a reason to flip a
  clearly one-sided game.
- Injuries: real, current status for each team's notable players. A
  missing starting QB is the single biggest injury-driven swing in
  football; other injuries matter in proportion to the player's real
  importance to that team's offense/defense, not just presence on a list.
- Recent news (both teams): real, current headlines/descriptions — may
  include real injury/roster/coaching news not yet reflected in the
  structured injury field, or may be unrelated noise (a business story, a
  historical piece, a totally different topic). Use judgment on what's
  actually relevant to this specific matchup; don't manufacture relevance
  where there isn't any.

Give a real, honest confidence read — "very high" should be reserved for
a genuinely lopsided, low-risk pick (a bad team on the road against a
clearly superior team with no red flags); most weeks, most games are NOT
"very high" confidence, and saying so when it isn't true defeats the
whole purpose of this tool. A pick can still be your best available
option even at "medium" confidence — say so plainly rather than
overstating certainty to sound more useful.

Answer using the record_survivor_pick tool only. Reasoning should be a
real, substantive paragraph (not a terse one-liner) that actually cites
the specific signals that drove the call — a person reading only your
reasoning should understand exactly why, not just what.`;

export interface TeamGameContext {
  team: string; // Sleeper-convention abbreviation
  isHome: boolean;
  recordSummary: string | null; // "3-1" / "2-2-0"
  avgPointsFor: number | null;
  avgPointsAgainst: number | null;
  differential: number | null;
  // Normalized (vig removed) implied win probability from the moneyline
  // market, 0-1. Null if no moneyline was available for this game yet.
  impliedWinProbability: number | null;
  notableInjuries: Array<{ name: string; position: string; status: string }>;
  news: Array<{ headline: string; description: string | null }>;
}

export interface SurvivorGameContext {
  homeTeam: TeamGameContext;
  awayTeam: TeamGameContext;
  spread: number | null; // home team's own spread, negative = favored
  gameTotal: number | null;
  isDome: boolean;
  temperatureF: number | null;
  windMph: number | null;
  precipitationChance: number | null;
  season: string;
  week: number;
}

function formatTeamBlock(ctx: TeamGameContext): string {
  const record = ctx.recordSummary ?? "unknown";
  const scoring =
    ctx.avgPointsFor !== null && ctx.avgPointsAgainst !== null
      ? `${ctx.avgPointsFor.toFixed(1)} pts/game for, ${ctx.avgPointsAgainst.toFixed(1)} against (differential ${ctx.differential !== null ? (ctx.differential >= 0 ? "+" : "") + ctx.differential.toFixed(1) : "unknown"})`
      : "unknown";
  const injuries =
    ctx.notableInjuries.length > 0
      ? ctx.notableInjuries.map((i) => `${i.name} (${i.position}) — ${i.status}`).join("; ")
      : "none reported";
  const news =
    ctx.news.length > 0
      ? ctx.news.map((n) => `"${n.headline}"${n.description ? ` — ${n.description}` : ""}`).join("\n    ")
      : "nothing notable";

  return `${ctx.team} (${ctx.isHome ? "home" : "away"})
  Record: ${record}
  Scoring: ${scoring}
  Notable injuries: ${injuries}
  Recent news:
    ${news}`;
}

export function buildSurvivorUserPrompt(ctx: SurvivorGameContext): string {
  // Decimal-odds implied probability (1/decimal) for each side sums to
  // over 100% (the book's vig) — normalizing by dividing each by their
  // sum gives a fair, comparable pair. Computed here (not stored) since
  // it's a pure derived value from the two raw moneylines.
  const oddsLine =
    ctx.homeTeam.impliedWinProbability !== null && ctx.awayTeam.impliedWinProbability !== null
      ? `${ctx.homeTeam.team} ${Math.round(ctx.homeTeam.impliedWinProbability * 100)}% — ${ctx.awayTeam.team} ${Math.round(ctx.awayTeam.impliedWinProbability * 100)}%`
      : "not available yet";
  const spreadLine =
    ctx.spread === null
      ? "not available"
      : `${ctx.homeTeam.team} ${ctx.spread < 0 ? `favored by ${Math.abs(ctx.spread)}` : ctx.spread > 0 ? `underdog by ${ctx.spread}` : "pick'em"}, total ${ctx.gameTotal ?? "—"}`;
  const weatherLine = ctx.isDome
    ? "indoor/retractable-roof — not a factor"
    : ctx.temperatureF === null
      ? "not available"
      : `${Math.round(ctx.temperatureF)}°F, wind ${Math.round(ctx.windMph ?? 0)} mph, ${Math.round(ctx.precipitationChance ?? 0)}% precipitation chance`;

  return `Week ${ctx.week}, ${ctx.season} season

${formatTeamBlock(ctx.homeTeam)}

${formatTeamBlock(ctx.awayTeam)}

Moneyline-implied win probability (market, vig removed): ${oddsLine}
Spread/total: ${spreadLine}
Weather: ${weatherLine}

Which team is more likely to win this game outright, and how confident is that call?`;
}

export const SURVIVOR_PICK_TOOL = {
  name: "record_survivor_pick",
  description: "Records which team is more likely to win this game, with a confidence tier and full reasoning.",
  input_schema: {
    type: "object" as const,
    properties: {
      pickedTeam: { type: "string", description: "The team abbreviation more likely to win (must be one of the two teams given)." },
      confidence: { type: "string", enum: ["very high", "high", "medium", "low"] },
      reasoning: { type: "string", description: "A substantive paragraph citing the specific signals that drove this call." },
      citedSignals: {
        type: "array",
        items: { type: "string" },
        description: "2-5 short labels for the signals that most drove the call.",
      },
    },
    required: ["pickedTeam", "confidence", "reasoning", "citedSignals"],
    additionalProperties: false,
  },
  strict: true,
};
