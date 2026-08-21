import "server-only";

// Confirmed via direct testing: a single Supabase request from inside a
// Next.js route handler succeeds reliably, but a tight sequential loop of
// ~20+ requests to the same host (exactly what the players-cache sync and
// every paginated cron read do) intermittently throws a raw `TypeError:
// fetch failed` from undici's connection pool — not a real Supabase error,
// since the identical call succeeds on its own and succeeds again on retry.
// This is the fix for that specific, reproduced failure mode, not a
// generic just-in-case wrapper.
export async function withRetry<T>(fn: () => PromiseLike<T>, attempts = 3, delayMs = 300): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}
