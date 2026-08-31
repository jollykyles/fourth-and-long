import "server-only";
import { getClaudeClient, CLAUDE_MODEL } from "@/lib/claude/client";
import {
  SYSTEM_PROMPT,
  buildUserPrompt,
  RECOMMENDATION_TOOL,
  type PlayerSignalContext,
} from "@/lib/claude/prompts";

export interface GeneratedRecommendation {
  verdict: "start" | "sit" | "flex-toss-up" | "cannot-play";
  reasoningMarkdown: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export async function generateRecommendation(
  ctx: PlayerSignalContext
): Promise<GeneratedRecommendation> {
  const client = getClaudeClient();
  const response = await client.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 400,
    // Cache breakpoint on the stable system block — only the first call in a
    // same-day batch of generations pays full price for it.
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [RECOMMENDATION_TOOL],
    tool_choice: { type: "tool", name: "record_recommendation" },
    messages: [{ role: "user", content: buildUserPrompt(ctx) }],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude didn't return a tool_use block.");
  }
  const input = toolUse.input as { verdict: string; reasoning: string; citedSignals: string[] };

  const reasoningMarkdown = `${input.reasoning}\n\n${input.citedSignals.map((s) => `- ${s}`).join("\n")}`;

  return {
    verdict: input.verdict as GeneratedRecommendation["verdict"],
    reasoningMarkdown,
    model: CLAUDE_MODEL,
    promptTokens: response.usage.input_tokens,
    completionTokens: response.usage.output_tokens,
  };
}
