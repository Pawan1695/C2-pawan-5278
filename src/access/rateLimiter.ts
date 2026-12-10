/**
 * Sliding-window limiter: remembers the timestamp of each recent call per key, so a burst at a
 * window boundary cannot double the limit. In-memory, therefore per process.
 */
export class RateLimiter {
  private readonly calls = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Records a call and returns true if it is within the limit. Rejected calls are not recorded. */
  tryAcquire(keyId: string): boolean {
    const now = this.clock();
    const cutoff = now - this.windowMs;
    const recent = (this.calls.get(keyId) ?? []).filter((timestamp) => timestamp > cutoff);

    if (recent.length >= this.limit) {
      this.calls.set(keyId, recent);
      return false;
    }
    recent.push(now);
    this.calls.set(keyId, recent);
    this.sweep(cutoff);
    return true;
  }

  /** Drops keys with no recent calls so the map cannot grow without bound. */
  private sweep(cutoff: number): void {
    if (this.calls.size < 1024) return;
    for (const [keyId, timestamps] of this.calls) {
      if ((timestamps[timestamps.length - 1] ?? 0) <= cutoff) this.calls.delete(keyId);
    }
  }
}
