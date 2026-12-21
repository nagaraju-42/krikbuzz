import { HttpError } from '../errors.js';

/**
 * In-memory sliding-window rate limiter (default: 5 requests per 10 seconds).
 * We record timestamps before running AI moderation so spammers can't burn LLM quota.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxHits = 5,
    private readonly windowMs = 10_000
  ) {}

  consume(key: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      throw new HttpError(429, `Rate limit exceeded: max ${this.maxHits} messages per ${this.windowMs / 1000}s`);
    }

    recent.push(now);
    this.hits.set(key, recent);
  }
}
