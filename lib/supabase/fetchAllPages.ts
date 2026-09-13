import "server-only";
import { withRetry } from "@/lib/supabase/withRetry";

const PAGE_SIZE = 1000;

// PostgREST caps a response at 1000 rows by default — a query with no
// .range()/pagination silently truncates past that, sorted or not. Real,
// confirmed production impact, 2026-09-13: lib/autopilot/
// computeTeamDecisions.ts's own recommendations query (ordered ascending
// by generated_at so a Map build can do last-write-wins per player) had
// exactly this bug once a week's row count passed 1000 (2955 real rows
// for one week, confirmed live) — the truncation kept only the OLDEST
// 1000 rows, so any player whose true latest recommendation fell in the
// dropped ~66% got evaluated against a stale, superseded verdict with no
// error or warning. Originally written for lib/recommendations/
// generate.ts's own paginated reads; moved here so every caller with this
// same "read everything matching a filter" shape gets the fix, not just
// the one that happened to hit it first.
export async function fetchAllPages<T>(
  query: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    // See lib/supabase/withRetry.ts — the same reproduced transient
    // connection-pool failure applies to any tight sequential-request loop
    // like this one, not just the players sync.
    const { data, error } = await withRetry(() => query(offset));
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}
