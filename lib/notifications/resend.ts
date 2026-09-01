import "server-only";

// resend.com — genuinely free tier (3,000 emails/month, 100/day, no card),
// chosen specifically to avoid another Sportradar-shaped "silently stops
// working" dependency. updates.4thandlong.gg confirmed live via a real
// test send (message accepted, real id returned) before this file existed.
const RESEND_URL = "https://api.resend.com/emails";
const FROM_ADDRESS = "4th & Long <notify@updates.4thandlong.gg>";

interface SendEmailResult {
  id: string;
}

export async function sendEmail(params: { to: string; subject: string; text: string }): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured.");

  const res = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: FROM_ADDRESS,
      to: params.to,
      subject: params.subject,
      text: params.text,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend send failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as SendEmailResult;
}
