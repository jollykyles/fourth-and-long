import "server-only";
import { getClaudeClient, CLAUDE_MODEL } from "@/lib/claude/client";
import { STASH_SYSTEM_PROMPT, buildStashUserPrompt, STASH_ASSESSMENT_TOOL, type StashAssessmentContext } from "@/lib/claude/stashPrompts";

export interface GeneratedStashAssessment {
  isStashWorthy: boolean;
  returnEstimate: string | null;
  reasoning: string;
  model: string;
}

export async function generateStashAssessment(ctx: StashAssessmentContext): Promise<GeneratedStashAssessment> {
  const client = getClaudeClient();
  const response = await client.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 300,
    system: [{ type: "text", text: STASH_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [STASH_ASSESSMENT_TOOL],
    tool_choice: { type: "tool", name: "record_stash_assessment" },
    messages: [{ role: "user", content: buildStashUserPrompt(ctx) }],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude didn't return a tool_use block.");
  }
  // Defensive against the exact shape Claude sends, same discipline as
  // lib/claude/generateSurvivorAnalysis.ts's own fix — strict:true +
  // required didn't stop a real, confirmed case elsewhere in this project
  // from occasionally coming back in an unexpected shape.
  const input = toolUse.input as { isStashWorthy?: unknown; returnEstimate?: unknown; reasoning?: unknown };
  const isStashWorthy = input.isStashWorthy === true;
  const rawReturnEstimate = typeof input.returnEstimate === "string" ? input.returnEstimate.trim() : "";

  return {
    isStashWorthy,
    returnEstimate: isStashWorthy && rawReturnEstimate ? rawReturnEstimate : null,
    reasoning: typeof input.reasoning === "string" ? input.reasoning : "",
    model: CLAUDE_MODEL,
  };
}
