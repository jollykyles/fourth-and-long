import "server-only";
import { sendEmail } from "@/lib/notifications/resend";

// Real gap found in a general audit, 2026-09-02: every cron route in this
// project either console.error'd on failure or just let curl --fail turn a
// GitHub Actions run red — nothing anywhere actually told anyone. This is
// the fix for the highest-impact routes (the two Auto-Pilot decide/execute
// crons and the digest send), reusing the Resend setup already wired up
// for the digest email rather than adding new infrastructure. Deliberately
// NOT wired into every cron route in the project — those three are where a
// silent failure has the most real consequence (a paying user's lineup
// literally not getting managed that day); the rest still just log to
// console for now.
const ADMIN_ALERT_EMAIL = process.env.ADMIN_ALERT_EMAIL;

export async function alertAdmin(routeName: string, err: unknown): Promise<void> {
  if (!ADMIN_ALERT_EMAIL) {
    console.error(`${routeName}: ADMIN_ALERT_EMAIL not configured, no alert sent`, err);
    return;
  }
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  try {
    await sendEmail({
      to: ADMIN_ALERT_EMAIL,
      subject: `[4th & Long] ${routeName} failed`,
      text: `${routeName} threw an unhandled error:\n\n${message}`,
    });
  } catch (sendErr) {
    // This IS the failure path already — nothing more useful to do than
    // log both errors and let the route's own 500/curl-fail be the visible
    // signal instead.
    console.error(`${routeName}: failed AND the alert email itself failed to send`, err, sendErr);
  }
}
