import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { getAutopilotStatus } from "@/lib/subscriptions/hasActiveAutopilot";

// Bearer or cookie session — the extension calls this (bearer) before
// letting a suggestion's Swap/Add button actually execute (see
// SyncedRosterPlan.tsx), since that execution goes straight from the
// browser to ESPN's API and never touches our backend at all, so this is
// the only checkpoint able to gate it. Also used by the web app's account
// page to distinguish "never subscribed" from "subscribed, but the last
// payment failed" (status: "past_due") — `entitled` alone can't tell
// those apart, and both callers already exist on this one endpoint rather
// than adding a second.
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const status = await getAutopilotStatus(authed.userId);
  return NextResponse.json({ entitled: status === "active", status });
}
