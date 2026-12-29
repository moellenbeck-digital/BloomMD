/**
 * Ticket #1364 — read many items at the same time, but evaluate them one after the other.
 *
 * A cloud store costs one HTTP round trip per map. Reading the candidates of a search one by one adds those
 * round trips up (185 maps ≈ 5.5 s); reading a bounded number at once does not change what is read, only when.
 * The consumer still takes the results in the order of `items` (`get(0)`, `get(1)`, …), so everything it derives
 * from them — hits, `similar`, order — is exactly what a sequential read would have produced.
 *
 * - At most `concurrency` reads are in flight at any moment.
 * - A read that fails yields `null` (the caller treats a map it cannot read as absent, as before); it never
 *   rejects, so no read that is still running after `stop()` can end up as an unhandled rejection.
 * - `ahead` limits how far beyond the item the consumer asks for next reads may start (default: unlimited).
 *   A search that can stop early (filter only, `limit` reached) sets it to the concurrency, so it never
 *   reads more than that many maps it will not need.
 * - `stop()` starts no further reads (reads already in flight finish and are dropped).
 */
export const SEARCH_READ_CONCURRENCY = 16;

export interface ReadAhead<T> {
  /** The result for `items[index]`; ask in ascending order, each index once. */
  get(index: number): Promise<T | null>;
  stop(): void;
}

export function readAhead<K, T>(items: readonly K[], read: (item: K) => Promise<T>, options: { concurrency?: number; ahead?: number } = {}): ReadAhead<T> {
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? SEARCH_READ_CONCURRENCY));
  const ahead = Math.max(1, options.ahead ?? Number.POSITIVE_INFINITY);
  const results: Array<Promise<T | null> | undefined> = new Array(items.length);
  let next = 0;
  let inFlight = 0;
  let consumed = 0;
  let stopped = false;

  const pump = (): void => {
    while (!stopped && next < items.length && inFlight < concurrency && next < consumed + ahead) {
      const index = next++;
      inFlight++;
      // `async` so that a store that throws before it returns a promise is a failed read as well.
      results[index] = (async () => read(items[index]!))()
        .catch((): null => null)
        .finally(() => {
          inFlight--;
          pump();
        });
    }
  };

  return {
    get(index) {
      consumed = index;
      pump();
      const result = results[index];
      if (!result) throw new Error(`readAhead: item ${index} was not started (stopped or out of range).`);
      return result.then((value) => {
        consumed = index + 1;
        pump();
        return value;
      });
    },
    stop() {
      stopped = true;
    },
  };
}
