import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/errors.js';
import { SlidingWindowRateLimiter, type RedisEvalLike } from '../src/middleware/rateLimit.js';

describe('Chat SlidingWindowRateLimiter (Local + Shared Redis Window)', () => {
  it('enforces 5 hits per 10 seconds locally and recovers cleanly after the window expires', async () => {
    const limiter = new SlidingWindowRateLimiter(5, 10_000);
    const t0 = 1_000_000;

    for (let i = 0; i < 5; i += 1) {
      await limiter.consumeAsync('demo:fan1', t0 + i * 100);
    }

    await expect(limiter.consumeAsync('demo:fan1', t0 + 900)).rejects.toMatchObject({ status: 429 });
    // After 10 seconds pass, older hits age out of the sliding window.
    await expect(limiter.consumeAsync('demo:fan1', t0 + 10_050)).resolves.toBeUndefined();
  });

  it('enforces one shared 5-hit limit across two independent worker limiters backed by Redis', async () => {
    const sharedStore = new Map<string, Array<{ score: number; member: string }>>();

    const sharedRedis: RedisEvalLike = {
      async eval(_script, _numKeys, key, minCutoff, maxHits, nowScore, member) {
        const k = String(key);
        const cutoff = Number(minCutoff);
        const limit = Number(maxHits);
        const items = (sharedStore.get(k) ?? []).filter((entry) => entry.score > cutoff);
        if (items.length >= limit) {
          sharedStore.set(k, items);
          return 0;
        }
        items.push({ score: Number(nowScore), member: String(member) });
        sharedStore.set(k, items);
        return 1;
      },
      async quit() {
        return 'OK';
      },
    };

    const hub1Limiter = new SlidingWindowRateLimiter(5, 10_000, sharedRedis);
    const hub2Limiter = new SlidingWindowRateLimiter(5, 10_000, sharedRedis);
    const t0 = 2_000_000;

    // Alternating hits across hub-1 and hub-2 must still cap at 5 total!
    await hub1Limiter.consumeAsync('demo:fan1', t0 + 10);
    await hub2Limiter.consumeAsync('demo:fan1', t0 + 20);
    await hub1Limiter.consumeAsync('demo:fan1', t0 + 30);
    await hub2Limiter.consumeAsync('demo:fan1', t0 + 40);
    await hub1Limiter.consumeAsync('demo:fan1', t0 + 50);

    try {
      await hub2Limiter.consumeAsync('demo:fan1', t0 + 60);
      expect.unreachable('Expected 6th hit across hub-2 to return 429');
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(429);
    }
  });
});
