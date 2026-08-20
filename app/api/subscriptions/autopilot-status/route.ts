import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";

// Bearer or cookie session — the extension calls this (bearer) before
// letting a suggestion's Swap/Add button actually execute (see
// SyncedRosterPlan.tsx), since that execution goes straight from the
// browser to ESPN's API and never touches our backend at all, so this is
// the only checkpoint able to gate it. Also still used by the web app for
// any future account/settings page (cookie session).
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const entitled = await hasActiveAutopilot(authed.userId);
  return NextResponse.json({ entitled });
}
