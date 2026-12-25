import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

describe('Predictions & Leaderboard HTTP/WS Contract', () => {
  const runtimes: ServerRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close();
    }
  });

  async function bootServer() {
    const runtime = await createServerRuntime({
      store: new MemoryStore(),
      llm: new NoopLlmProvider(),
      bus: new LocalPubSub(),
      startDemoLoop: false,
      oversPerInnings: 4,
    });
    runtimes.push(runtime);
    await new Promise<void>((resolve) => runtime.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = runtime.httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
    };
  }

  it('enforces prediction auth, locking, single-entry rule, and updates leaderboard over HTTP + WS', async () => {
    const { baseUrl, wsUrl } = await bootServer();

    // Unauthenticated prediction rejected
    const unauth = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(unauth.status).toBe(401);

    const fan1 = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'p1@example.com', password: 'password123', name: 'Player One' });
    const fan2 = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'p2@example.com', password: 'password123', name: 'Player Two' });
    const admin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    // Invalid bucket rejected
    const badBucket = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1.body.token}`)
      .send({ innings: 1, over: 1, bucket: '99+' });
    expect(badBucket.status).toBe(400);

    // Valid predictions before Over 1 starts
    const ok1 = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1.body.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(ok1.status).toBe(201);

    const ok2 = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(ok2.status).toBe(201);

    // Double prediction blocked
    const dup = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1.body.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(dup.status).toBe(409);

    // Watch WebSocket for leaderboard broadcast when Over 1 finishes
    const ws = new WebSocket(`${wsUrl}?matchId=demo`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const wsFrames: Array<{ type: string; actualRuns?: number }> = [];
    ws.on('message', (raw) => wsFrames.push(JSON.parse(raw.toString('utf8'))));

    // Bowl 6 legal deliveries totaling 12 runs (bucket '11+')
    for (const runs of [2, 2, 2, 2, 2, 2]) {
      await request(baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${admin.body.token}`)
        .send({ runs });
    }

    // Over 1 is now locked for new predictors
    const late = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1.body.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(late.status).toBe(409);

    const lbRes = await request(baseUrl).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([
      { rank: 1, userId: fan1.body.user.id, name: 'Player One', totalPoints: 10, predictionsCount: 1, exactHits: 1 },
      { rank: 2, userId: fan2.body.user.id, name: 'Player Two', totalPoints: 3, predictionsCount: 1, exactHits: 0 },
    ]);

    const lbEvent = wsFrames.find((f) => f.type === 'leaderboard');
    expect(lbEvent?.actualRuns).toBe(12);
    ws.close();

    // Verify grounded /stats endpoint and missing match handling
    const statsRes = await request(baseUrl).get('/api/matches/demo/stats').expect(200);
    expect(statsRes.body.stats.overallTopScorer).toBeTruthy();
    expect(statsRes.body.stats.innings[0].totalRuns).toBe(12);
    await request(baseUrl).get('/api/matches/missing/stats').expect(404);

    // Verify fan cannot pause/resume simulator while admin can control it cleanly
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fan1.body.token}`)
      .send({ action: 'pause' })
      .expect(403);

    const paused = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ action: 'pause' })
      .expect(200);
    expect(paused.body.status).toBe('paused');

    const resumed = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ action: 'resume' })
      .expect(200);
    expect(resumed.body.status).toBe('running');
  });
});
