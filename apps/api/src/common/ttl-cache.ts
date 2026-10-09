/**
 * A tiny in-memory cache for values that are expensive to compute and the same for everyone (national leaderboards).
 *  - Entries expire after their time to live, measured on the injected clock.
 *  - Callers that arrive while a value is being computed share that one computation, so a burst of requests at the
 *    top of a minute costs one query, not hundreds.
 *  - A failed computation is never cached.
 *  - The cache holds at most `max` entries; the oldest go first.
 * It is per process. With several API instances each keeps its own copy, which is fine for a 60-second leaderboard.
 */
export class TtlCache<V> {
  private entries = new Map<string, { expires: number; value: Promise<V> }>();

  constructor(private max = 200) {}

  async getOrLoad(key: string, now: Date, ttlMs: number, load: () => Promise<V>): Promise<V> {
    if (ttlMs <= 0) return load();
    const t = now.getTime();
    const hit = this.entries.get(key);
    if (hit && hit.expires > t) return hit.value;

    const value = load();
    this.entries.set(key, { expires: t + ttlMs, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    this.trim(t);
    return value;
  }

  get size() {
    return this.entries.size;
  }

  clear() {
    this.entries.clear();
  }

  private trim(now: number) {
    if (this.entries.size <= this.max) return;
    for (const [k, e] of this.entries) if (e.expires <= now) this.entries.delete(k);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
