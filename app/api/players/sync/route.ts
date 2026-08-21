import { NextResponse } from "next/server";
import { syncPlayers } from "@/lib/players/sync";

// Cron-only — see lib/players/sync.ts for the actual logic (also called
// directly by app/api/cron/autopilot-run/route.ts). Gated by CRON_SECRET so
// nothing user-facing can trigger it.
export async function POST(req: Request) {
  const secret = req.headers.get("x-cron-secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await syncPlayers();
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Sync failed." }, { status: 500 });
  }
}
