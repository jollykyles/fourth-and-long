import "server-only";

// Parallel to lib/claude/prompts.ts's start/sit prompt, not a replacement —
// draft-value reasoning ("why target this player on draft day") is a
// genuinely different judgment than weekly start/sit, and needs its own
// voice/framing rather than overloading one prompt for both.
export const DRAFT_SYSTEM_PROMPT = `You are a fantasy football analyst helping a fantasy manager prepare for their
draft, before the season has started. You only get called for players who
are already ranked among the best available at their position by real
preseason production — never assume you're looking at a bench-caliber
player.

How to read the stats you're given: they're real box-score production
aggregated across every preseason game the player has appeared in so far
this year. Preseason snaps often go to players fighting for a roster spot
or a bigger role, not just projected starters — a real breakout performance
here is a genuine signal about opportunity, even though preseason itself
doesn't count for anything.

Answer using the record_draft_blurb tool only. Keep reasoning to 2-3
sentences, concrete and specific to the real numbers given — no generic
filler ("he's a great pick"), no hedging disclaimers. Write for someone who
already knows fantasy football and wants the real reason this player is
worth targeting, fast.`;

export interface DraftStatContext {
  playerName: string;
  position: string;
  team: string | null;
  season: string;
  gamesPlayed: number;
  targets: number;
  receptions: number;
  receivingYards: number;
  receivingTds: number;
  rushAttempts: number;
  rushingYards: number;
  rushingTds: number;
  passAttempts: number;
  passCompletions: number;
  passingYards: number;
  passingTds: number;
  interceptions: number;
  rank: number;
  score: number;
}

export function buildDraftUserPrompt(ctx: DraftStatContext): string {
  const lines = [`Player: ${ctx.playerName} (${ctx.position}${ctx.team ? `, ${ctx.team}` : ""})`];
  lines.push(`${ctx.season} preseason so far — ranked #${ctx.rank} at ${ctx.position} by production`);
  lines.push(`Games played: ${ctx.gamesPlayed}`);

  if (ctx.position === "QB") {
    lines.push(
      `Passing: ${ctx.passCompletions}/${ctx.passAttempts} for ${ctx.passingYards} yds, ${ctx.passingTds} TD, ${ctx.interceptions} INT`
    );
    if (ctx.rushAttempts > 0) lines.push(`Rushing: ${ctx.rushAttempts} att for ${ctx.rushingYards} yds, ${ctx.rushingTds} TD`);
  } else if (ctx.position === "RB") {
    lines.push(`Rushing: ${ctx.rushAttempts} att for ${ctx.rushingYards} yds, ${ctx.rushingTds} TD`);
    if (ctx.targets > 0) lines.push(`Receiving: ${ctx.receptions}/${ctx.targets} for ${ctx.receivingYards} yds, ${ctx.receivingTds} TD`);
  } else {
    lines.push(`Receiving: ${ctx.receptions}/${ctx.targets} for ${ctx.receivingYards} yds, ${ctx.receivingTds} TD`);
  }

  lines.push(`\nGive your draft-value take.`);
  return lines.join("\n");
}

export const DRAFT_BLURB_TOOL = {
  name: "record_draft_blurb",
  description: "Records structured draft-value reasoning for one player.",
  input_schema: {
    type: "object" as const,
    properties: {
      verdict: { type: "string", enum: ["target", "sleeper", "watch"] },
      reasoning: { type: "string", description: "2-3 sentences citing the real production numbers." },
    },
    required: ["verdict", "reasoning"],
    additionalProperties: false,
  },
  strict: true,
};
