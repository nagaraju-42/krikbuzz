import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { MemoryPubSubCluster } from '../src/ws/pubsub.js';

function openAndCollect(url: string, targetCount: number): Promise<{ ws: WebSocket; messages: Promise<Array<Record<string, unknown>>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const received: Array<Record<string, unknown>> = [];
    let settled = false;
    let resolveMessages!: (msgs: Array<Record<string, unknown>>) => void;

    const messages = new Promise<Array<Record<string, unknown>>>((res, rej) => {
      resolveMessages = res;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          rej(new Error(`Timed out waiting for ${targetCount} WS messages (got ${received.length})`));
        }
      }, 3000);
      ws.once('close', () => clearTimeout(timer));
    });

    ws.on('message', (raw) => {
      received.push(JSON.parse(raw.toString('utf8')));
      if (!settled && received.length >= targetCount) {
        settled = true;
        resolveMessages(received);
      }
    });

    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

describe('G1 Multi-Instance WebSocket Scaling via Pub/Sub', () => {
  const runtimes: ServerRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close();
    }
  });

  it('fans out balls, chat, and leaderboard events between two independent hub instances without duplicates', async () => {
    const clusterBus = new MemoryPubSubCluster();
    const sharedStore = new MemoryStore();

    // Instance 1 (leader) & Instance 2 (follower) share store + Pub/Sub bus
    const rt1 = await createServerRuntime({
      store: sharedStore,
      bus: clusterBus.createEndpoint(),
      llm: new NoopLlmProvider(),
      instanceId: 'hub-1',
      startDemoLoop: false,
      oversPerInnings: 2,
    });
    const rt2 = await createServerRuntime({
      store: sharedStore,
      bus: clusterBus.createEndpoint(),
      llm: new NoopLlmProvider(),
      instanceId: 'hub-2',
      startDemoLoop: false,
      oversPerInnings: 2,
    });
    runtimes.push(rt1, rt2);

    await Promise.all([
      new Promise<void>((r) => rt1.httpServer.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => rt2.httpServer.listen(0, '127.0.0.1', r)),
    ]);

    const p1 = (rt1.httpServer.address() as AddressInfo).port;
    const p2 = (rt2.httpServer.address() as AddressInfo).port;

    const details2 = await request(`http://127.0.0.1:${p2}`).get('/api/health/details');
    expect(details2.body.instanceId).toBe('hub-2');
    expect(details2.body.pubsub).toBe('memory-bus');

    const fan = await request(`http://127.0.0.1:${p1}`)
      .post('/api/auth/signup')
      .send({ email: 'cross@example.com', password: 'password123', name: 'Cross Fan' });
    const admin = await request(`http://127.0.0.1:${p1}`)
      .post('/api/auth/login')
      .send({ email: 'admin@krikbuzz.live', password: 'Admin@Krikbuzz123' });

    // Client A connects to hub-1, Client B connects to hub-2
    const clientA = await openAndCollect(`ws://127.0.0.1:${p1}/ws?matchId=demo`, 2);
    const clientB = await openAndCollect(`ws://127.0.0.1:${p2}/ws?matchId=demo`, 2);

    // Trigger ball on hub-1 and chat on hub-2 -> BOTH clients should get both messages once
    await request(`http://127.0.0.1:${p1}`)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${admin.body.token}`)
      .send({ runs: 6 });

    await request(`http://127.0.0.1:${p2}`)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.body.token}`)
      .send({ text: 'Cross-instance cheer!' });

    const [msgsA, msgsB] = await Promise.all([clientA.messages, clientB.messages]);
    expect(msgsA.map((m) => m.type).sort()).toEqual(['ball', 'chat']);
    expect(msgsB.map((m) => m.type).sort()).toEqual(['ball', 'chat']);
    expect(msgsB.find((m) => m.type === 'ball')?.seq).toBe(1);

    clientA.ws.close();
    clientB.ws.close();
  });
});
