import "server-only";

// Best-effort, per-warm-instance-only rate limiter — this project has no
// Redis/Upstash or other shared store, so this is NOT distributed: a
// determined attacker spinning up requests across many different Vercel
// instances could still get around it. Matched to the actual realistic
// risk it exists for (lib/generate/recommendations' own comment — a single
// signed-in user, or a bug in the extension causing a request loop from
// one client) rather than a hardened defense against a determined
// attacker, which would need real shared infrastructure this project
// doesn't have yet.
const buckets = new Map<string, number[]>();

export function isRateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const timestamps = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (timestamps.length >= max) {
    buckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  buckets.set(key, timestamps);
  return false;
}
