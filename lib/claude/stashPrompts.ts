// "Is this hurt, highly-ranked player actually worth stashing" — a real,
// different question from the regular start/sit recommendation, which
// only ever looks at "can they help THIS week" and correctly says no for
// anyone on IR. This asks the opposite: now that someone's unavailable,
// is their absence short enough and their ceiling high enough that a
// smart manager should grab them now, before they're healthy, rather
// than wait? Reuses the recommendation engine's own most recent
// reasoning as its only input — that reasoning already synthesizes real
// injury-note/news detail (confirmed live, 2026-10-09: it already
// correctly distinguishes "season-ending ACL tear" from "high-ankle
// sprain, expected back Week 6" without this prompt needing to re-derive
// either from scratch) rather than asking this call to read raw signals
// a second time.
export const STASH_SYSTEM_PROMPT = `You are a fantasy football analyst deciding whether an injured, highly-drafted player is worth stashing on a bench/IR slot right now, before they're healthy — NOT whether they can play this week (they can't; that's already established).

A player is worth stashing when BOTH are true:
1. Their absence is genuinely temporary — the reasoning below describes a real timeline for return (even a rough one, like "a few weeks" or "Week 6"), not a season-ending injury, retirement, or indefinite/unknown-duration situation.
2. They were a real, notable fantasy asset before getting hurt (their draft rank, given below, is already your signal for this — you don't need to re-judge their talent).

A player is NOT worth stashing when EITHER is true:
- The reasoning describes a season-ending injury, or any situation with genuinely no real return timeline at all (including "unclear," "indefinite," or simply no return information present).
- The reasoning doesn't actually support real stash value for some other clear reason you can point to.

Ground your return estimate ONLY in what the reasoning text actually says — if it names a week number or a rough duration, use that; if it's vague, say so honestly ("timeline unclear beyond 'a few weeks'") rather than inventing false precision. Never guess a date the source text doesn't support.

When recording your answer: if isStashWorthy is false, send an empty string for returnEstimate — there's nothing honest to say about a return timeline for a player who isn't a real stash candidate.`;

export interface StashAssessmentContext {
  playerName: string;
  position: string | null;
  nflTeam: string | null;
  draftBoardRank: number | null;
  mostRecentVerdict: string;
  mostRecentReasoning: string;
}

export function buildStashUserPrompt(ctx: StashAssessmentContext): string {
  return `Player: ${ctx.playerName} (${ctx.position ?? "?"}, ${ctx.nflTeam ?? "FA"})
Preseason draft-board rank at their position: ${ctx.draftBoardRank ?? "unranked"}

Most recent start/sit verdict: "${ctx.mostRecentVerdict}"
Most recent reasoning:
${ctx.mostRecentReasoning}

Based only on this, is ${ctx.playerName} worth stashing right now?`;
}

export const STASH_ASSESSMENT_TOOL = {
  name: "record_stash_assessment",
  description: "Records whether an injured player is worth stashing, and why.",
  input_schema: {
    type: "object" as const,
    properties: {
      isStashWorthy: { type: "boolean" },
      // Plain string, not nullable — Claude is told to send "" when
      // isStashWorthy is false, and the caller discards this field
      // either way in that case rather than relying on a nullable-type
      // schema under strict tool-calling, which isn't a pattern already
      // proven elsewhere in this codebase.
      returnEstimate: {
        type: "string",
        description: "Short, honest return estimate grounded in the source reasoning. Empty string if not stash-worthy.",
      },
      reasoning: { type: "string", description: "1-2 sentences explaining the call." },
    },
    required: ["isStashWorthy", "returnEstimate", "reasoning"],
    additionalProperties: false,
  },
  strict: true,
};
