import "server-only";
import Anthropic from "@anthropic-ai/sdk";

// Model comes from an env var, not hardcoded — swapping Haiku for Sonnet
// later (see plan's cost-control notes) should be a one-line config change,
// not a code change.
export const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5-20251001";

let client: Anthropic | null = null;

export function getClaudeClient(): Anthropic {
  if (!client) {
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });
  }
  return client;
}
