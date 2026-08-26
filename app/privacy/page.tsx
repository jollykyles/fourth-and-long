import Link from "next/link";
import { BrandMark } from "@/components/AuthShell";

// Public, unauthenticated (not under (app), and /privacy isn't in
// proxy.ts's PROTECTED_PATHS) -- required reading material for the Chrome
// Web Store review, specifically because the extension requests the
// `cookies` permission. Content here must stay accurate to what the code
// actually does; if the data this app collects or how it's used changes,
// this page has to change with it, not just the code.
const SECTIONS = [
  {
    title: "What we collect",
    body: [
      "Account info: your email and password (handled by Supabase Auth -- we never see or store your raw password).",
      "ESPN credentials: the espn_s2 and SWID values from your browser's ESPN session, captured only when you explicitly connect a league or enable Auto-Pilot. These are encrypted (AES-256-GCM) before they're ever written to our database, and are only decrypted in memory, transiently, to make a request to ESPN on your behalf.",
      "Billing info: if you subscribe to Auto-Pilot, payment is handled entirely by Stripe -- we never see or store your card details.",
      "Extension auth token: a random token (not your password) stored locally in your browser via chrome.storage, used to authenticate the extension to our backend.",
    ],
  },
  {
    title: "What we don't do",
    body: [
      "We don't use third-party analytics or ad-tracking of any kind.",
      "We don't sell your data, ESPN credentials, or fantasy team information to anyone.",
      "We don't read or write anything on espn.com beyond your own fantasy football league and team.",
    ],
  },
  {
    title: "Why the extension asks for cookie access",
    body: [
      "The 4th & Long browser extension requests permission to read cookies on fantasy.espn.com. This is used exactly once per connection: after you click \"Connect\" on an explicit consent screen describing what's being captured, it reads your espn_s2/SWID session values so our backend can act on ESPN on your behalf (viewing your roster, and -- only if you turn on Auto-Pilot -- setting your lineup or making waiver moves). It is never read silently, never on any other site, and never from a background process without that consent step having happened first.",
    ],
  },
  {
    title: "How to remove your data",
    body: [
      "You can revoke Auto-Pilot access and delete a connected league at any time from your Account settings. To delete your account entirely, contact us at the address below and we'll remove your account, connected leagues, and stored credentials.",
    ],
  },
  {
    title: "Contact",
    body: ["Questions about this policy: support@4thandlong.gg"],
  },
];

export default function PrivacyPage() {
  return (
    <div className="relative flex flex-1 flex-col">
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between px-6 py-6">
        <Link href="/" className="flex items-center gap-2">
          <BrandMark size={22} />
          <span className="font-display text-sm font-extrabold tracking-wide text-chalk">4TH &amp; LONG</span>
        </Link>
        <Link href="/auth/login" className="text-sm font-medium text-chalk-dim underline-offset-2 transition-colors hover:text-chalk hover:underline">
          Log in
        </Link>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-10">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Privacy Policy</h1>
          <p className="mt-2 text-sm text-chalk-dim">Last updated August 25, 2026.</p>
        </div>

        {SECTIONS.map((section) => (
          <section key={section.title} className="flex flex-col gap-2">
            <h2 className="font-display text-sm font-bold tracking-wide text-accent">{section.title}</h2>
            <ul className="flex flex-col gap-2">
              {section.body.map((line) => (
                <li key={line} className="text-sm leading-relaxed text-chalk-dim">
                  {line}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </div>
  );
}
