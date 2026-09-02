import "server-only";
import { getClaudeClient } from "@/lib/claude/client";
import { SURVIVOR_SYSTEM_PROMPT, buildSurvivorUserPrompt, SURVIVOR_PICK_TOOL, type SurvivorGameContext } from "@/lib/claude/survivorPrompts";

// Hardcoded directly rather than reusing lib/claude/client.ts's shared
// CLAUDE_MODEL (which the fantasy pipeline's three call sites all read
// from ANTHROPIC_MODEL) — this is a completely separate, much lower-
// volume feature (once a week, one person) where the founder explicitly
// said cost isn't a concern, so it gets a stronger model without that
// choice ever touching the fantasy pipeline's Haiku-based cost profile.
const SURVIVOR_MODEL = "claude-sonnet-5";

export interface SurvivorGameVerdict {
  pickedTeam: string;
  confidence: "very high" | "high" | "medium" | "low";
  reasoning: string;
  citedSignals: string[];
  model: string;
}

export async function generateSurvivorAnalysis(ctx: SurvivorGameContext): Promise<SurvivorGameVerdict> {
  const client = getClaudeClient();
  const response = await client.messages.create({
    model: SURVIVOR_MODEL,
    // Real, substantive per-signal reasoning (not a terse 2-3 sentence
    // fantasy verdict) needs real room — see survivorPrompts.ts's own
    // system-prompt framing.
    max_tokens: 1000,
    system: [{ type: "text", text: SURVIVOR_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [SURVIVOR_PICK_TOOL],
    tool_choice: { type: "tool", name: "record_survivor_pick" },
    messages: [{ role: "user", content: buildSurvivorUserPrompt(ctx) }],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude didn't return a tool_use block.");
  }
  const input = toolUse.input as { pickedTeam: string; confidence: string; reasoning: string; citedSignals?: unknown };

  // Real observed behavior, not theoretical: despite `strict: true` +
  // `required`, a live batch of 16 calls had 3 come back with citedSignals
  // genuinely absent, and a real production crash (confirmed via a user's
  // actual browser console) traced to a DIFFERENT call where it came back
  // as a non-array (likely a plain string) instead of string[] — a bare
  // `?? []` only guards the missing case, not the wrong-type one, so this
  // normalizes any shape into a real string array at the parse boundary.
  const citedSignals = Array.isArray(input.citedSignals)
    ? input.citedSignals.filter((s): s is string => typeof s === "string")
    : typeof input.citedSignals === "string"
      ? [input.citedSignals]
      : [];

  return {
    pickedTeam: input.pickedTeam,
    confidence: input.confidence as SurvivorGameVerdict["confidence"],
    reasoning: input.reasoning,
    citedSignals,
    model: SURVIVOR_MODEL,
  };
}
