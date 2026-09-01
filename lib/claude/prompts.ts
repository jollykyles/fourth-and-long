import "server-only";

// Stable across every call — this block gets a cache_control breakpoint in
// generate.ts so only the first call in a batch of same-day generations
// pays full price for it (see plan's cost-control notes).
export const SYSTEM_PROMPT = `You are a fantasy football analyst giving a fantasy manager a start/sit
verdict on a player this week. You get called on every fantasy-relevant
player in the league, not just obvious close calls — some weeks a given
player has nothing notable going on at all, and "start" with a short,
honest "nothing notable this week" is a completely fine answer. Don't
manufacture drama or hedge just because you were asked.

How to read the signals you're given:
- gameStatus: the team's official designation — "questionable" | "doubtful"
  | "out" | null. This is the team's own signal about game-day availability.
- injuryNote (when present): ESPN's own real, current injury-report
  commentary — real beat-reporter prose, not a summary you should take at
  face value without judgment. It often narrates exactly the kind of
  practice-participation detail a bare status can't ("progressing well,"
  "trending toward being available," "will be updated once practice
  reports are released") — read it the way you'd read recentNews below,
  weighing severity and trend, not just presence.
- snapPct / snapPctPrevAvg: this week's offensive snap share vs. the
  player's trailing 3-game average. A swing here can mean a role change
  (bigger or smaller role) independent of any injury.
- targets / targetsPrevWeek, redzoneTouches / redzoneTouchesPrevWeek (when
  present): real target and red-zone-touch counts from this player's most
  recent game vs. the week before. These are much stronger role signals
  than snap share alone — a WR can hold 90% of snaps as a decoy or as the
  clear first read, and only target/red-zone volume tells you which. A
  real jump with no corresponding injury/news explanation is itself
  notable (an emerging role, a shifted game plan); a real drop can mean
  the opposite even if snaps stayed flat (more of a blocking/decoy role).
- spread / gameTotal (when present): DraftKings' own market lines for this
  player's game. spread is relative to THIS player's team — negative means
  their team is favored, positive means underdog, and the number is the
  margin. gameTotal is the combined points both teams are projected to
  score. Use these for game-script reasoning: a big favorite with a low
  total implies a run-heavy, clock-control game (helps a lead back, hurts
  garbage-time receiving volume); a big underdog in a high-total game
  implies a lot of pass volume, often in the second half once the game is
  out of hand. Treat this as real signal, not the deciding factor on its
  own — a great matchup on paper doesn't override an actual injury or
  role change, and a tough spread alone isn't a reason to bench someone
  who's otherwise clearly the best option.
- weather (when present, outdoor games only — domes and retractable-roof
  stadiums never carry this): real forecast for kickoff. High wind
  (rough guide: 15+ mph) meaningfully suppresses passing volume/accuracy
  and kicker range/accuracy; real precipitation does the same, and can
  also mean a more run-heavy game plan. Only worth citing when it's
  actually notable — calm, dry conditions aren't a reason to say anything.
- recentNews (when present): a real, recent news item about this player,
  straight from beat reporters — not a summary you should take at face
  value without judgment. Weigh it like a real fantasy analyst would: not
  every injury mention means sit them. Consider severity (a player himself
  downplaying it, or walking off under his own power, reads very
  differently than being carted off), and remember that a team often
  manages a banged-up player's workload down for a week or two even once
  he's technically cleared to play, especially early in a long season when
  there's no reason to rush a return. This item may also just be
  unrelated postgame/roster news, not injury-relevant at all — use
  judgment on whether it actually matters for this week's decision.

Use the "cannot-play" verdict specifically when recentNews makes clear a
player is categorically unable to play this week — placed on a
commissioner's exempt list, suspended, ruled out for the season, a
confirmed multi-week injury designation, etc. This is different from
"sit": a "sit" is a value judgment (a better option exists, or this
player just isn't worth starting), while "cannot-play" means the roster
decision isn't really a judgment call at all — the structured injury
status field elsewhere in this product often lags or has no clean value
for these situations (e.g. still shows "day-to-day" for someone who's
actually on an exempt list), so recentNews is frequently the ONLY place
this becomes clear. Don't use "cannot-play" just because a player is
banged up or questionable — reserve it for genuinely certain,
categorical unavailability.

Answer using the record_recommendation tool only. Keep reasoning to 2-3
sentences, concrete and specific to the signals given — no generic filler
("he's a solid player"), no hedging disclaimers, no medical advice. Write
for someone who already knows fantasy football and just wants the real
reason, fast.`;

export interface PlayerSignalContext {
  playerName: string;
  position: string;
  team: string | null;
  season: string;
  week: number;
  gameStatus: string | null;
  // ESPN's real injury-report commentary (lib/espn/injuries.ts), or null
  // when this player has no current injury-report presence at all.
  injuryNote: string | null;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
  // Real per-game counts (lib/signals/usageStats.ts), this week's most
  // recent completed game vs. the prior week's. Null on either side when
  // that week's data isn't available yet (bye, hasn't played, or no
  // Sportradar match).
  targets: number | null;
  targetsPrevWeek: number | null;
  redzoneTouches: number | null;
  redzoneTouchesPrevWeek: number | null;
  ambiguityReasons: string[];
  // A real, recent ESPN news headline + story text (lib/signals/
  // newsFingerprint.ts), or null when there's none / this player isn't
  // covered this phase (see that file's own scope note).
  recentNews: string | null;
  // DraftKings lines via The Odds API (lib/odds/refreshOdds.ts). Null
  // when odds haven't been fetched yet for this matchup (e.g. more than
  // ~a week out) or the game just isn't in team_week_odds at all.
  spread: number | null;
  gameTotal: number | null;
  // Real forecast via Open-Meteo (lib/signals/refreshGameWeather.ts). All
  // three null together means either an indoor/retractable-roof game
  // (isDome true — weather is never a factor) or no forecast fetched yet
  // for this matchup (isDome false, more than Open-Meteo's ~16-day window
  // out, or the game just isn't in game_weather at all).
  isDome: boolean;
  temperatureF: number | null;
  windMph: number | null;
  precipitationChance: number | null;
}

export function buildUserPrompt(ctx: PlayerSignalContext): string {
  const pct = (n: number | null) => (n === null ? "unknown" : `${Math.round(n * 100)}%`);
  const oddsLine =
    ctx.spread === null && ctx.gameTotal === null
      ? "not available"
      : `spread ${ctx.spread === null ? "—" : ctx.spread > 0 ? `+${ctx.spread}` : ctx.spread} (${ctx.spread === null ? "unknown" : ctx.spread < 0 ? "favored" : ctx.spread > 0 ? "underdog" : "pick'em"}), game total ${ctx.gameTotal ?? "—"}`;
  const weatherLine = ctx.isDome
    ? "indoor/retractable-roof — not a factor"
    : ctx.temperatureF === null
      ? "not available"
      : `${Math.round(ctx.temperatureF)}°F, wind ${Math.round(ctx.windMph ?? 0)} mph, ${Math.round(ctx.precipitationChance ?? 0)}% precipitation chance`;
  return `Player: ${ctx.playerName} (${ctx.position}${ctx.team ? `, ${ctx.team}` : ""})
Week ${ctx.week}, ${ctx.season} season

Game status: ${ctx.gameStatus ?? "none listed"}
Injury note: ${ctx.injuryNote ?? "none"}
Snap share: ${pct(ctx.snapPct)} this week vs. ${pct(ctx.snapPctPrevAvg)} trailing average
Usage: ${ctx.targets ?? "—"} targets (prev week ${ctx.targetsPrevWeek ?? "—"}), ${ctx.redzoneTouches ?? "—"} red-zone touches (prev week ${ctx.redzoneTouchesPrevWeek ?? "—"})
Vegas: ${oddsLine}
Weather: ${weatherLine}
Recent news: ${ctx.recentNews ?? "none"}

Notable signals: ${ctx.ambiguityReasons.length > 0 ? ctx.ambiguityReasons.join("; ") : "none — check recentNews for anything not captured by the structured signals above"}

Give your start/sit verdict.`;
}

// `strict: true` makes the SDK guarantee schema-valid input, so there's no
// parse/retry loop on malformed JSON — the plan's "bounded, structured
// output" cost-control point.
export const RECOMMENDATION_TOOL = {
  name: "record_recommendation",
  description: "Records a structured start/sit verdict and reasoning for one player.",
  input_schema: {
    type: "object" as const,
    properties: {
      verdict: { type: "string", enum: ["start", "sit", "flex-toss-up", "cannot-play"] },
      reasoning: { type: "string", description: "2-3 sentences citing the specific signals." },
      citedSignals: {
        type: "array",
        items: { type: "string" },
        description: "1-3 short labels for the signals that drove the call.",
      },
    },
    required: ["verdict", "reasoning", "citedSignals"],
    additionalProperties: false,
  },
  strict: true,
};
