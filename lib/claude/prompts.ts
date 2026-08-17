import "server-only";

// Stable across every call — this block gets a cache_control breakpoint in
// generate.ts so only the first call in a batch of same-day generations
// pays full price for it (see plan's cost-control notes).
export const SYSTEM_PROMPT = `You are a fantasy football analyst helping a fantasy manager decide whether to
start or sit a player who's on the roster fringe (bench/flex) this week. You
only get called for players already flagged as genuine close calls — never
assume you're looking at an obvious start or an obvious bench player.

How to read the signals you're given:
- practiceWed/Thu/Fri: "full" | "limited" | "dnp" (did not participate) |
  null (no practice that day, or nothing reported yet). A trend across the
  week (e.g. limited -> limited -> full) matters more than any single day.
- gameStatus: the team's official designation — "questionable" | "doubtful"
  | null. This is the team's own signal about game-day availability.
- snapPct / snapPctPrevAvg: this week's offensive snap share vs. the
  player's trailing 3-game average. A swing here can mean a role change
  (bigger or smaller role) independent of any injury.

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
  practiceWed: string | null;
  practiceThu: string | null;
  practiceFri: string | null;
  gameStatus: string | null;
  snapPct: number | null;
  snapPctPrevAvg: number | null;
  ambiguityReasons: string[];
}

export function buildUserPrompt(ctx: PlayerSignalContext): string {
  const pct = (n: number | null) => (n === null ? "unknown" : `${Math.round(n * 100)}%`);
  return `Player: ${ctx.playerName} (${ctx.position}${ctx.team ? `, ${ctx.team}` : ""})
Week ${ctx.week}, ${ctx.season} season

Practice: Wed ${ctx.practiceWed ?? "—"} / Thu ${ctx.practiceThu ?? "—"} / Fri ${ctx.practiceFri ?? "—"}
Game status: ${ctx.gameStatus ?? "none listed"}
Snap share: ${pct(ctx.snapPct)} this week vs. ${pct(ctx.snapPctPrevAvg)} trailing average

Flagged as a close call because: ${ctx.ambiguityReasons.join("; ")}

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
      verdict: { type: "string", enum: ["start", "sit", "flex-toss-up"] },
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
