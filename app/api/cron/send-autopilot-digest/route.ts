import { NextResponse } from "next/server";
import { sendAutopilotDigests } from "@/lib/notifications/autopilotDigest";

export const maxDuration = 30;

function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Runs once daily, shortly after autopilot-run's own sweep (see
// .github/workflows/send-autopilot-digest.yml) so the digest reflects the
// run that just happened, not yesterday's.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await sendAutopilotDigests();
    return NextResponse.json({ result });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Digest send failed." }, { status: 500 });
  }
}
