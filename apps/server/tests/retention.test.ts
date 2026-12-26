import { describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { createServerRuntime } from '../src/index.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

describe('Long-run cycle retention & monotonic sequencing', () => {
  it('prunes archived cycles older than 2 cycles ago while keeping seq monotonic', async () => {
    const store = new MemoryStore();
    const runtime = await createServerRuntime({
      store,
      llm: new NoopLlmProvider(),
      bus: new LocalPubSub(),
      startDemoLoop: false,
      oversPerInnings: 1,
    });

    try {
      // Bowl across 4 short cycles (1 ball + reset each) to cross retention threshold (cycle 4 -> keeps >= 2).
      for (let cycle = 1; cycle <= 4; cycle += 1) {
        await runtime.simulator.stepMatch('demo', { runs: 2 });
        if (cycle < 4) {
          await store.updateMatch('demo', {
            status: 'completed',
          });
        }
      }

      // Let fire-and-forget prune resolve
      await new Promise((r) => setTimeout(r, 30));

      const remaining = await store.getBallsAfter('demo', 0);
      expect(remaining.length).toBeGreaterThan(0);
      expect(remaining.every((b) => b.cycle >= 2)).toBe(true);
      // seq remains strictly increasing across all 4 cycles (1, 2, 3, 4)
      expect(remaining[remaining.length - 1].seq).toBe(4);
    } finally {
      await runtime.close();
    }
  });
});
