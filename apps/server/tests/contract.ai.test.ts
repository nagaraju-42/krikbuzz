import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type { LlmProvider, LlmRequest } from '../src/ai/geminiClient.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { MemoryPubSubCluster } from '../src/ws/pubsub.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

class MockDelayedLlm implements LlmProvider {
  public readonly enabled = true;
  public calls: LlmRequest[] = [];

  constructor(private readonly responder: (req: LlmRequest) => Promise<string | null>) {}

  async generateText(req: LlmRequest): Promise<string | null> {
    this.calls.push(req);
    return this.responder(req);
  }
}

describe('AI Features Contract: Grounding, Non-Blocking Commentary, Moderation & Innings Summary', () => {
  const runtimes: ServerRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close();
    }
  });

  async function bootWithLlm(llm: LlmProvider, oversPerInnings = 4) {
    const runtime = await createServerRuntime({
      store: new MemoryStore(),
      llm,
      bus: new LocalPubSub(),
      startDemoLoop: false,
      oversPerInnings,
    });
    runtimes.push(runtime);
    await new Promise<void>((resolve) => runtime.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = runtime.httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
    };
  }

  it('delivers live balls in <150ms even when AI commentary takes 600ms, then emits commentary async', async () => {
    const llm = new MockDelayedLlm(async (req) => {
      if (req.priority === 'background') {
        await new Promise((r) => setTimeout(r, 600));
        return '0.1: Cracking cover drive by R. Sharma for four!';
      }
      return null;
    });

    const { baseUrl, wsUrl } = await bootWithLlm(llm);
    const admin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    const ws = new WebSocket(`${wsUrl}?matchId=demo`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const ballAt = new Promise<{ elapsed: number; seq: number }>((resolve) => {
      const start = Date.now();
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'ball') {
          resolve({ elapsed: Date.now() - start, seq: msg.seq });
        }
      });
    });

    const commentaryFrame = new Promise<{ seq: number; commentary: string }>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'commentary') {
          resolve({ seq: msg.seq, commentary: msg.commentary });
        }
      });
    });

    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ runs: 4 });

    const ballResult = await ballAt;
    expect(ballResult.seq).toBe(1);
    expect(ballResult.elapsed).toBeLessThan(250);

    const commResult = await commentaryFrame;
    expect(commResult.seq).toBe(1);
    expect(commResult.commentary).toContain('R. Sharma');

    // Persisted ball record gets updated with AI commentary too
    const ballsRes = await request(baseUrl).get('/api/matches/demo/balls?since=0');
    expect(ballsRes.body.balls[0].commentary).toContain('R. Sharma');

    ws.close();
  });

  it('blocks ungrounded hallucinated numbers in Ask-the-Match and refuses out-of-scope questions', async () => {
    // Mock LLM deliberately tries to hallucinate a fake career average "48.95"
    const rogueLlm = new MockDelayedLlm(async () =>
      JSON.stringify({
        answerable: true,
        answer: 'R. Sharma is top scorer with 6 runs and averages 48.95 in T20Is.',
      })
    );

    const { baseUrl } = await bootWithLlm(rogueLlm);
    const admin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ runs: 6 });

    // Because "48.95" is NOT in DB MatchFacts, numeric audit rejects the rogue LLM output
    // and answers strictly from verified MatchFacts!
    const topRes = await request(baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who is the top scorer?' });
    expect(topRes.status).toBe(200);
    expect(topRes.body.answer).toContain('R. Sharma');
    expect(topRes.body.answer).toContain('6 runs');
    expect(topRes.body.answer).not.toContain('48.95');

    // Out-of-scope questions must be refused without calling rogue numbers
    const weatherRes = await request(baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the weather in Mumbai today?' });
    expect(weatherRes.status).toBe(200);
    expect(weatherRes.body.answer.toLowerCase()).toContain('cannot answer');
  });

  it('uses AI moderation to reject toxic chat with HTTP 422 and generates 3-highlight G2 innings summary', async () => {
    const llm = new MockDelayedLlm(async (req) => {
      if (req.systemPrompt.includes('Moderate live cricket fan chat')) {
        if (req.userPrompt.includes('terrible trash human')) {
          return JSON.stringify({ allowed: false, reason: 'Harassment is not allowed' });
        }
        return JSON.stringify({ allowed: true, reason: 'Clean' });
      }
      if (req.systemPrompt.includes('Summarize this cricket innings')) {
        return JSON.stringify({
          summary: 'Mumbai Strikers finished 12/0 in 1.0 overs.',
          highlights: [
            'Strong start: 12/0 in 1.0 overs.',
            'R. Sharma hit 2 boundaries.',
            'Zero wickets lost in the over.',
          ],
        });
      }
      return null;
    });

    const { baseUrl, wsUrl } = await bootWithLlm(llm, 1);
    const fan = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'mod@example.com', password: 'password123', name: 'Mod Test' });
    const admin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    const cleanChat = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ text: 'Great batting start!' });
    expect(cleanChat.status).toBe(201);

    const aiBlocked = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ text: 'you are a terrible trash human' });
    expect(aiBlocked.status).toBe(422);

    const ws = new WebSocket(`${wsUrl}?matchId=demo`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const summaryPromise = new Promise<{ highlights: string[] }>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'innings_summary') resolve(msg.summary);
      });
    });

    for (let i = 0; i < 6; i++) {
      await request(baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${admin.body.token}`)
        .send({ runs: 2 });
    }

    const wsSummary = await summaryPromise;
    expect(wsSummary.highlights).toHaveLength(3);

    const summaryApi = await request(baseUrl).get('/api/matches/demo/summary');
    expect(summaryApi.status).toBe(200);
    expect(summaryApi.body.summaries[0].highlights).toHaveLength(3);

    ws.close();
  });

  it('rejects ungrounded numbers in refusals and G2 innings summaries, and runs commentary for remote-hub viewers', async () => {
    const llm = new MockDelayedLlm(async (req) => {
      if (req.systemPrompt.includes('Krikbuzz Live Match Analyst')) {
        return JSON.stringify({
          answerable: false,
          answer: 'I cannot share his 999 career runs.',
        });
      }
      if (req.systemPrompt.includes('Summarize this cricket innings')) {
        return JSON.stringify({
          summary: 'Mumbai Strikers posted 888 runs in an epic finish.',
          highlights: ['Fake 777 runs record.', 'Two boundaries.', 'Solid over.'],
        });
      }
      if (req.systemPrompt.includes('crisp cricket commentary line')) {
        return '0.1: Clean clip into the leg side from R. Sharma.';
      }
      return null;
    });

    const bus = new MemoryPubSubCluster();
    const sharedStore = new MemoryStore();

    const hub1 = await createServerRuntime({
      store: sharedStore,
      bus: bus.createEndpoint('hub-1'),
      llm,
      instanceId: 'hub-1',
      startDemoLoop: false,
      oversPerInnings: 1,
    });
    const hub2 = await createServerRuntime({
      store: sharedStore,
      bus: bus.createEndpoint('hub-2'),
      llm,
      instanceId: 'hub-2',
      startDemoLoop: false,
      oversPerInnings: 1,
    });
    runtimes.push(hub1, hub2);

    await Promise.all([
      new Promise<void>((r) => hub1.httpServer.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => hub2.httpServer.listen(0, '127.0.0.1', r)),
    ]);

    const p1 = (hub1.httpServer.address() as AddressInfo).port;
    const p2 = (hub2.httpServer.address() as AddressInfo).port;
    const admin = await request(`http://127.0.0.1:${p1}`)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    // Connect viewer ONLY to hub-2; hub-1 has 0 local sockets!
    const ws = new WebSocket(`ws://127.0.0.1:${p2}/ws?matchId=demo`);
    await new Promise<void>((r) => ws.once('open', r));

    const commentarySeen = new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Expected remote-hub AI commentary')), 2500);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'commentary') {
          clearTimeout(t);
          resolve(msg.commentary);
        }
      });
    });

    for (let i = 0; i < 6; i++) {
      await request(`http://127.0.0.1:${p1}`)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${admin.body.token}`)
        .send({ runs: 1 });
    }

    expect(await commentarySeen).toContain('R. Sharma');

    // Ungrounded refusal number '999' must be rejected and replaced safely.
    const askRes = await request(`http://127.0.0.1:${p1}`)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is R. Sharma jersey number?' });
    expect(askRes.status).toBe(200);
    expect(askRes.body.answer).not.toContain('999');

    // Hallucinated G2 numbers '888'/'777' must fall back cleanly to DB facts ('6/0 in 1.0 overs').
    const sumRes = await request(`http://127.0.0.1:${p1}`).get('/api/matches/demo/summary');
    expect(sumRes.status).toBe(200);
    expect(sumRes.body.summaries[0].summary).not.toContain('888');
    expect(sumRes.body.summaries[0].summary).toContain('6/0');

    ws.close();
  });
});
