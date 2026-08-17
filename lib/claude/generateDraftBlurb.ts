import "server-only";
import { getClaudeClient, CLAUDE_MODEL } from "@/lib/claude/client";
import {
  DRAFT_SYSTEM_PROMPT,
  buildDraftUserPrompt,
  DRAFT_BLURB_TOOL,
  type DraftStatContext,
} from "@/lib/claude/draftPrompts";

export interface GeneratedDraftBlurb {
  verdict: "target" | "sleeper" | "watch";
  reasoningMarkdown: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export async function generateDraftBlurb(ctx: DraftStatContext): Promise<GeneratedDraftBlurb> {
  const client = getClaudeClient();
  const response = await client.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 300,
    system: [{ type: "text", text: DRAFT_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [DRAFT_BLURB_TOOL],
    tool_choice: { type: "tool", name: "record_draft_blurb" },
    messages: [{ role: "user", content: buildDraftUserPrompt(ctx) }],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude didn't return a tool_use block.");
  }
  const input = toolUse.input as { verdict: string; reasoning: string };

  return {
    verdict: input.verdict as GeneratedDraftBlurb["verdict"],
    reasoningMarkdown: input.reasoning,
    model: CLAUDE_MODEL,
    promptTokens: response.usage.input_tokens,
    completionTokens: response.usage.output_tokens,
  };
}
