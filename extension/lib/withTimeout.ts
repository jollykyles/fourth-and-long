// Without this, a hung background-worker round trip (a known MV3 gotcha —
// the service worker can go idle/terminate between messages) or, for ESPN,
// simply never seeing the fetch the interceptor is watching for, left the
// panel showing "Loading…" forever with no way out. Every panel data-fetch
// goes through this now instead.
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
