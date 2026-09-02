import "server-only";
import { getClaudeClient } from "@/lib/claude/client";
import {
  SEASON_STRATEGY_SYSTEM_PROMPT,
  buildSeasonStrategyUserPrompt,
  SEASON_STRATEGY_TOOL,
  type SeasonStrategyTeamOption,
} from "@/lib/claude/survivorPrompts";
import type { SeasonGrid } from "@/lib/survivor/computeSeasonGrid";

// Same hardcoded-separately-from-the-fantasy-pipeline reasoning as
// lib/claude/generateSurvivorAnalysis.ts.
const SURVIVOR_MODEL = "claude-sonnet-5";

export interface SeasonStrategyResult {
  narrative: string;
  model: string;
}

export async function generateSeasonStrategy(params: {
  season: string;
  currentWeek: number;
  entryLabel: string;
  usedTeams: string[];
  grid: SeasonGrid;
}): Promise<SeasonStrategyResult> {
  const usedSet = new Set(params.usedTeams);
  const options: SeasonStrategyTeamOption[] = Object.entries(params.grid)
    .filter(([team]) => !usedSet.has(team))
    .map(([team, weeks]) => ({
      team,
      weeks: Object.entries(weeks).map(([week, cell]) => ({
        week: Number(week),
        opponent: cell.opponent,
        isHome: cell.isHome,
        winProbability: cell.winProbability,
        source: cell.source,
      })),
    }));

  const client = getClaudeClient();
  const response = await client.messages.create({
    model: SURVIVOR_MODEL,
    // A real season-long plan across many teams/weeks needs more room
    // than a single game's verdict — bumped from an initial 1500 after a
    // live run showed the reasoning alone could consume most of that,
    // leaving lookAheadPlan empty.
    max_tokens: 3000,
    system: [{ type: "text", text: SEASON_STRATEGY_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [SEASON_STRATEGY_TOOL],
    tool_choice: { type: "tool", name: "record_season_strategy" },
    messages: [
      {
        role: "user",
        content: buildSeasonStrategyUserPrompt({ season: params.season, currentWeek: params.currentWeek, entryLabel: params.entryLabel, options }),
      },
    ],
  });

  const toolUse = response.content.find((b) => b.type === "tool_use");
  if (!toolUse || toolUse.type !== "tool_use") {
    throw new Error("Claude didn't return a tool_use block.");
  }
  const input = toolUse.input as { currentWeekPick?: unknown; currentWeekReasoning?: unknown; lookAheadPlan?: unknown };

  const str = (v: unknown, fallback: string) => (typeof v === "string" && v.length > 0 ? v : fallback);
  const narrative = `**This week: ${str(input.currentWeekPick, "—")}**\n\n${str(input.currentWeekReasoning, "")}\n\n**Looking ahead:**\n${str(input.lookAheadPlan, "")}`;

  return { narrative, model: SURVIVOR_MODEL };
}
