import { describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { createServerRuntime } from '../src/index.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

describe('Over predictions locking, scoring & leaderboard ranking', () => {
  it('locks predictions once an over starts (even on a wide), blocks duplicates, and scores 10/3/0 after over completion', async () => {
    const store = new MemoryStore();
    const runtime = await createServerRuntime({
      store,
      llm: new NoopLlmProvider(),
      bus: new LocalPubSub(),
      startDemoLoop: false,
      oversPerInnings: 2,
    });

    try {
      const fanA = await store.signup({ email: 'a@example.com', password: 'password123', name: 'Asha' });
      const fanB = await store.signup({ email: 'b@example.com', password: 'password123', name: 'Bikram' });
      const fanC = await store.signup({ email: 'c@example.com', password: 'password123', name: 'Charan' });

      // Before Over 1 starts, all three fans predict Over 1
      await store.createPrediction({ matchId: 'demo', userId: fanA.user.id, innings: 1, over: 1, bucket: '6-10' });
      await store.createPrediction({ matchId: 'demo', userId: fanB.user.id, innings: 1, over: 1, bucket: '0-5' });
      await store.createPrediction({ matchId: 'demo', userId: fanC.user.id, innings: 1, over: 1, bucket: '11+' });

      // Duplicate prediction by fanA for Over 1 must reject with 409
      await expect(
        store.createPrediction({ matchId: 'demo', userId: fanA.user.id, innings: 1, over: 1, bucket: '0-5' })
      ).rejects.toMatchObject({ status: 409 });

      // Bowl a WIDE on ball 1 of Over 1 -> Over 1 is immediately locked even though legalBalls === 0
      await runtime.simulator.stepMatch('demo', { extraType: 'wide', runs: 1 });
      const fanD = await store.signup({ email: 'd@example.com', password: 'password123', name: 'Divya' });
      await expect(
        store.createPrediction({ matchId: 'demo', userId: fanD.user.id, innings: 1, over: 1, bucket: '0-5' })
      ).rejects.toMatchObject({ status: 409 });

      // Divya CAN still predict Over 2 while Over 1 is in progress
      const over2Pred = await store.createPrediction({
        matchId: 'demo',
        userId: fanD.user.id,
        innings: 1,
        over: 2,
        bucket: '0-5',
      });
      expect(over2Pred.over).toBe(2);

      // Complete Over 1 with 6 legal balls totaling 8 runs (1 wide + 1 + 1 + 4 + 0 + 1 + 0 = 8 -> bucket '6-10')
      await runtime.simulator.stepMatch('demo', { runs: 1 });
      await runtime.simulator.stepMatch('demo', { runs: 1 });
      await runtime.simulator.stepMatch('demo', { runs: 4 });
      await runtime.simulator.stepMatch('demo', { runs: 0 });
      await runtime.simulator.stepMatch('demo', { runs: 1 });
      await runtime.simulator.stepMatch('demo', { runs: 0 });

      const leaderboard = await store.getLeaderboard('demo');
      expect(leaderboard).toEqual([
        { rank: 1, userId: fanA.user.id, name: 'Asha', totalPoints: 10, predictionsCount: 1, exactHits: 1 },
        { rank: 2, userId: fanB.user.id, name: 'Bikram', totalPoints: 3, predictionsCount: 1, exactHits: 0 },
        { rank: 3, userId: fanC.user.id, name: 'Charan', totalPoints: 3, predictionsCount: 1, exactHits: 0 },
        { rank: 4, userId: fanD.user.id, name: 'Divya', totalPoints: 0, predictionsCount: 1, exactHits: 0 },
      ]);
    } finally {
      await runtime.close();
    }
  });
});
