import crypto from 'node:crypto';
import { Redis } from 'ioredis';
import { HttpError } from '../errors.js';

const SLIDING_WINDOW_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
local count = redis.call('ZCARD', KEYS[1])
if count >= tonumber(ARGV[2]) then
  return 0
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1
`;

export interface RedisEvalLike {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  quit(): Promise<unknown>;
}

/**
 * Sliding-window rate limiter (default: 5 messages per 10 seconds).
 * Uses an atomic Redis sorted-set window when configured so multi-worker hubs
 * enforce one shared cap, falling back cleanly to process-local memory.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly redis: RedisEvalLike | null;

  constructor(
    private readonly maxHits = 5,
    private readonly windowMs = 10_000,
    redisOrUrl?: string | RedisEvalLike
  ) {
    if (typeof redisOrUrl === 'string' && redisOrUrl.trim()) {
      const isTls = redisOrUrl.startsWith('rediss://') || redisOrUrl.includes('.upstash.io');
      const client = new Redis(redisOrUrl, {
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        ...(isTls ? { tls: { rejectUnauthorized: false } } : {}),
      });
      client.on('error', (err) => console.error('[redis-ratelimit]', err.message));
      this.redis = client;
    } else if (redisOrUrl && typeof redisOrUrl === 'object') {
      this.redis = redisOrUrl;
    } else {
      this.redis = null;
    }
  }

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

  async consumeAsync(key: string, now = Date.now()): Promise<void> {
    if (!this.redis) {
      this.consume(key, now);
      return;
    }

    try {
      const allowed = await this.redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        `krikbuzz:rl:${key}`,
        now - this.windowMs,
        this.maxHits,
        now,
        `${now}:${crypto.randomUUID()}`,
        this.windowMs + 1000
      );

      if (Number(allowed) === 0) {
        throw new HttpError(429, `Rate limit exceeded: max ${this.maxHits} messages per ${this.windowMs / 1000}s`);
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      // Fall back to process-local memory if Redis hiccups rather than failing valid chat.
      this.consume(key, now);
    }
  }

  async close(): Promise<void> {
    if (this.redis) {
      await Promise.allSettled([this.redis.quit()]);
    }
  }
}
