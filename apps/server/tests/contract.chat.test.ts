import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

describe('Fan Chat, Rate Limit & Moderation Contract', () => {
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
    });
    runtimes.push(runtime);
    await new Promise<void>((resolve) => runtime.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = runtime.httpServer.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      wsUrl: `ws://127.0.0.1:${addr.port}/ws`,
    };
  }

  it('broadcasts chat in realtime, blocks abuse with 422, and enforces 5 msgs / 10s rate limit', async () => {
    const { baseUrl, wsUrl } = await bootServer();

    const unauth = await request(baseUrl).post('/api/matches/demo/chat').send({ text: 'Go Mumbai!' });
    expect(unauth.status).toBe(401);

    const fan = await request(baseUrl)
      .post('/api/auth/signup')
      .send({ email: 'chatfan@example.com', password: 'password123', name: 'Chat Fan' });
    const token = fan.body.token as string;

    const ws = new WebSocket(`${wsUrl}?matchId=demo`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const receivedChat = new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WS chat timeout')), 2000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'chat') {
          clearTimeout(t);
          resolve(msg);
        }
      });
    });

    // 1st valid chat -> 201 + WS broadcast
    const ok = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'What a shot!' });
    expect(ok.status).toBe(201);
    expect(ok.body.message.text).toBe('What a shot!');

    const wsMsg = await receivedChat;
    expect((wsMsg.message as { text: string }).text).toBe('What a shot!');

    // Abusive message -> 422 and not saved
    const blocked = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'kill yourself idiot' });
    expect(blocked.status).toBe(422);

    // 3 more valid messages bring hits inside 10s window to 5 (1 + 1 blocked + 3 valid = 5)
    for (let i = 0; i < 3; i++) {
      const res = await request(baseUrl)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ text: `Cheer #${i + 1}` });
      expect(res.status).toBe(201);
    }

    // 6th hit within 10s -> 429
    const limited = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Too fast!' });
    expect(limited.status).toBe(429);

    // History only persisted the 4 clean messages
    const history = await request(baseUrl).get('/api/matches/demo/chat');
    expect(history.status).toBe(200);
    expect(history.body.messages.length).toBe(4);

    ws.close();
  });
});
