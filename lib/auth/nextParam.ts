// Only ever a same-origin relative path — a bare domain or a
// protocol-relative "//evil.com" is rejected so a `next` param can never be
// used as an open redirect. Shared by login, signup, and the email-callback
// route so a user coming from a protected path (e.g. /extension/connect,
// proxy.ts) lands back where they meant to go instead of always on
// /dashboard.
export function safeNextPath(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  return value;
}
