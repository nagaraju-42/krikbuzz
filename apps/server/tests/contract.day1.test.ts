import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function collectMessages(ws: WebSocket, count: number, timeoutMs = 4000): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const msgs: Array<Record<string, unknown>> = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${count} WS messages (got ${msgs.length})`));
    }, timeoutMs);

    const onMessage = (raw: WebSocket.RawData) => {
      msgs.push(JSON.parse(raw.toString('utf8')));
      if (msgs.length >= count) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(msgs);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('Day 1 Contract: Health, Auth, Simulator, Replay & 50-Client Realtime', () => {
  const runtimes: ServerRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close();
    }
  });

  async function bootTestServer(oversPerInnings = 20) {
    const runtime = await createServerRuntime({
      store: new MemoryStore(),
      llm: new NoopLlmProvider(),
      bus: new LocalPubSub(),
      startDemoLoop: false,
      oversPerInnings,
    });
    runtimes.push(runtime);

    await new Promise<void>((resolve) => {
      runtime.httpServer.listen(0, '127.0.0.1', resolve);
    });
    const addr = runtime.httpServer.address() as AddressInfo;
    return {
      runtime,
      baseUrl: `http://127.0.0.1:${addr.port}`,
      wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
    };
  }

  it('serves exact health payload and enforces signup/login/admin roles', async () => {
    const { baseUrl } = await bootTestServer();

    const health = await request(baseUrl).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    // Even if a malicious client passes role:'admin' on signup, server forces role:'fan'.
    const signup = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'virat@example.com', password: 'password123', name: 'Virat', role: 'admin' });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTypeOf('string');
    expect(signup.body.user.role).toBe('fan');

    // Unauthenticated simulate -> 401
    const unauth = await request(baseUrl).post('/api/matches/demo/simulate').send({ runs: 4 });
    expect(unauth.status).toBe(401);

    // Fan simulate -> 403
    const forbidden = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${signup.body.token}`)
      .send({ runs: 4 });
    expect(forbidden.status).toBe(403);

    // Seeded admin login -> 200 and simulate -> 201
    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const okSim = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
      .send({ runs: 6 });
    expect(okSim.status).toBe(201);
    expect(okSim.body.ball.seq).toBe(1);
    expect(okSim.body.scoreboard.runs).toBe(6);
    expect(okSim.body.scoreboard.overs).toBe('0.1');
  });

  it('tracks legal vs illegal balls accurately and replays missed balls via HTTP & /ws', async () => {
    const { baseUrl, wsUrl } = await bootTestServer();

    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });
    const adminToken = adminLogin.body.token as string;

    // Bowl seq 1 (legal 4), seq 2 (wide 1 -> does NOT advance legal balls), seq 3 (legal 2)
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ extraType: 'wide', runs: 1 });
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 2 });

    const matches = await request(baseUrl).get('/api/matches');
    expect(matches.status).toBe(200);
    expect(matches.body.matches[0].scoreboard.runs).toBe(7);
    expect(matches.body.matches[0].scoreboard.overs).toBe('0.2');

    // HTTP replay since=1 -> seq 2 and 3
    const httpReplay = await request(baseUrl).get('/api/matches/demo/balls?since=1');
    expect(httpReplay.status).toBe(200);
    expect(httpReplay.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3]);

    // WS reconnect replay since=1 must send seq 2, 3 first, then live seq 4 in order
    const ws = await openWs(`${wsUrl}?matchId=demo&since=1`);
    const waitForThree = collectMessages(ws, 3);

    // Give replay handler a brief tick, then emit live seq 4
    await new Promise((r) => setTimeout(r, 30));
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 1 });

    const frames = await waitForThree;
    expect(frames.map((f) => ({ type: f.type, seq: f.seq }))).toEqual([
      { type: 'ball', seq: 2 },
      { type: 'ball', seq: 3 },
      { type: 'ball', seq: 4 },
    ]);
    ws.close();
  });

  it('fans out a live ball to 50 concurrent WebSocket clients in under 1 second', async () => {
    const { baseUrl, wsUrl } = await bootTestServer();

    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });
    const adminToken = adminLogin.body.token as string;

    const clients = await Promise.all(
      Array.from({ length: 50 }, () => openWs(`${wsUrl}?matchId=demo`))
    );
    const waiters = clients.map((c) => collectMessages(c, 1, 1000));

    const startedAt = Date.now();
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });

    const results = await Promise.all(waiters);
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1000);
    for (const msgs of results) {
      expect(msgs[0].type).toBe('ball');
      expect(msgs[0].seq).toBe(1);
    }

    for (const c of clients) c.close();
  });

  it('loops a completed match to cycle 2 while keeping seq monotonically increasing', async () => {
    const { baseUrl } = await bootTestServer(1); // 1-over match for fast cycle test

    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });
    const adminToken = adminLogin.body.token as string;

    // Complete 1st innings (6 legal balls of 1 run each -> target = 7)
    for (let i = 0; i < 6; i++) {
      await request(baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ runs: 1 });
    }

    // Complete 2nd innings chase with 2 sixes -> match completes
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6 });
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 6 });

    const completed = await request(baseUrl).get('/api/matches/demo');
    expect(completed.body.match.status).toBe('completed');

    // Next ball starts Cycle 2 automatically while seq climbs to 9!
    const nextCycleBall = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ runs: 4 });
    expect(nextCycleBall.status).toBe(201);
    expect(nextCycleBall.body.ball.cycle).toBe(2);
    expect(nextCycleBall.body.ball.seq).toBe(9);
    expect(nextCycleBall.body.scoreboard.runs).toBe(4);
  });

  it('rejects malformed JSON and invalid ?since=/unknown match params cleanly, and scopes leaderboard after admin reset', async () => {
    const { baseUrl } = await bootTestServer(2);

    const badJson = await request(baseUrl)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"brokenJson":');
    expect(badJson.status).toBe(400);

    const badSince = await request(baseUrl).get('/api/matches/demo/balls?since=-5');
    expect(badSince.status).toBe(400);

    const missingMatch = await request(baseUrl).get('/api/matches/unknown-match/balls');
    expect(missingMatch.status).toBe(404);

    const fan = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'resetfan@example.com', password: 'password123', name: 'Reset Fan' });
    const admin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' })
      .expect(201);

    const lbBefore = await request(baseUrl).get('/api/matches/demo/leaderboard');
    expect(lbBefore.body.leaderboard).toHaveLength(1);

    const stepRes = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ runs: 4 });
    expect(stepRes.status).toBe(201);
    expect(stepRes.body.ball.seq).toBe(1);

    const resetRes = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ action: 'reset' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.match.currentCycle).toBe(2);

    // Leaderboard starts fresh for Cycle 2 while ball seq stays monotonic at 2.
    const lbAfter = await request(baseUrl).get('/api/matches/demo/leaderboard');
    expect(lbAfter.body.leaderboard).toHaveLength(0);

    const afterResetBall = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ runs: 1 });
    expect(afterResetBall.status).toBe(201);
    expect(afterResetBall.body.ball.cycle).toBe(2);
    expect(afterResetBall.body.ball.seq).toBe(2);
  });
});
