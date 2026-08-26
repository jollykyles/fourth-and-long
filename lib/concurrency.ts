// No such helper existed anywhere in this codebase before — the one
// sequential loop that actually needed bounding (lib/recommendations/
// generate.ts's Claude-call loop) had none, confirmed by grep. Small and
// generic on purpose: a worker-pool pattern, not a queue/rate-limiter — good
// enough for "run these concurrently, but not all at once" without pulling
// in a dependency for it.
export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
