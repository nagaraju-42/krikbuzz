import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import type webpushTypes from 'web-push';
import { afterEach, describe, expect, it } from 'vitest';
import { NoopLlmProvider } from '../src/ai/geminiClient.js';
import { loadConfig } from '../src/config/env.js';
import { MemoryStore } from '../src/db/memoryStore.js';
import { createServerRuntime, type ServerRuntime } from '../src/index.js';
import { WicketPushNotifier } from '../src/notifications/webPush.js';
import { LocalPubSub } from '../src/ws/pubsub.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof webpushTypes;

describe('Bonus: Web Push Wicket Notifications Contract', () => {
  const runtimes: ServerRuntime[] = [];

  afterEach(async () => {
    while (runtimes.length > 0) {
      await runtimes.pop()!.close();
    }
  });

  async function bootWithPush(pushNotifier: WicketPushNotifier) {
    const runtime = await createServerRuntime({
      store: new MemoryStore(),
      llm: new NoopLlmProvider(),
      bus: new LocalPubSub(),
      pushNotifier,
      startDemoLoop: false,
      oversPerInnings: 4,
    });
    runtimes.push(runtime);
    await new Promise<void>((resolve) => runtime.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = runtime.httpServer.address() as AddressInfo;
    return {
      runtime,
      baseUrl: `http://127.0.0.1:${addr.port}`,
    };
  }

  it('exposes public VAPID status and saves push subscriptions cleanly', async () => {
    const vapid = webpush.generateVAPIDKeys();
    const notifier = new WicketPushNotifier(vapid.publicKey, vapid.privateKey, 'mailto:test@krikbuzz.live');
    const { baseUrl } = await bootWithPush(notifier);

    const keyRes = await request(baseUrl).get('/api/matches/demo/push/public-key').expect(200);
    expect(keyRes.body.enabled).toBe(true);
    expect(keyRes.body.publicKey).toBe(vapid.publicKey);

    await request(baseUrl)
      .post('/api/matches/demo/push/subscribe')
      .send({ endpoint: 'not-a-url', keys: { p256dh: '', auth: '' } })
      .expect(400);

    const subRes = await request(baseUrl)
      .post('/api/matches/demo/push/subscribe')
      .send({
        endpoint: 'https://push.example.test/sub/fan-1',
        keys: { p256dh: 'p256dh-test-key', auth: 'auth-test-key' },
      })
      .expect(201);

    expect(subRes.body.subscription.matchId).toBe('demo');
    expect(subRes.body.subscription.userId).toBeNull();
    expect(subRes.body.subscription.endpoint).toBe('https://push.example.test/sub/fan-1');

    await request(baseUrl)
      .delete('/api/matches/demo/push/subscribe')
      .send({ endpoint: 'https://push.example.test/sub/fan-1' })
      .expect(200);
  });

  it('fires Web Push only on wickets and sixes and prunes 410 expired endpoints automatically', async () => {
    const delivered: Array<{ endpoint: string; payload: { title: string; body: string; seq: number } }> = [];
    const notifier = new WicketPushNotifier(
      'pub-key-mock',
      'priv-key-mock',
      'mailto:test@krikbuzz.live',
      async (sub, rawPayload) => {
        if (sub.endpoint.includes('/expired')) {
          const err = new Error('Gone') as Error & { statusCode?: number };
          err.statusCode = 410;
          throw err;
        }
        delivered.push({
          endpoint: sub.endpoint,
          payload: JSON.parse(rawPayload),
        });
      }
    );

    const { baseUrl } = await bootWithPush(notifier);

    const cfg = loadConfig();
    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: cfg.seedAdminEmail, password: cfg.seedAdminPassword })
      .expect(200);
    const adminToken = adminLogin.body.token as string;

    await request(baseUrl)
      .post('/api/matches/demo/push/subscribe')
      .send({
        endpoint: 'https://push.example.test/active',
        keys: { p256dh: 'p256dh-active-key-1', auth: 'auth-active-1' },
      })
      .expect(201);

    await request(baseUrl)
      .post('/api/matches/demo/push/subscribe')
      .send({
        endpoint: 'https://push.example.test/expired',
        keys: { p256dh: 'p256dh-expired-key-2', auth: 'auth-expired-2' },
      })
      .expect(201);

    // Non-wicket 4-run boundary must not send a push alert.
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', runs: 4, isWicket: false })
      .expect(201);

    await new Promise((r) => setTimeout(r, 40));
    expect(delivered).toHaveLength(0);

    // Wicket triggers push to active endpoint and prunes the 410 endpoint.
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', runs: 0, isWicket: true, wicketType: 'bowled' })
      .expect(201);

    await new Promise((r) => setTimeout(r, 60));
    expect(delivered).toHaveLength(1);
    expect(delivered[0].endpoint).toBe('https://push.example.test/active');
    expect(delivered[0].payload.title).toContain('WICKET!');
    expect(delivered[0].payload.body).toContain('bowled');

    // Six also triggers push alert to active endpoint and skips the pruned 410 endpoint.
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', runs: 6, isWicket: false })
      .expect(201);

    await new Promise((r) => setTimeout(r, 60));
    expect(delivered).toHaveLength(2);
    expect(delivered[1].payload.title).toContain('SIX!');

    // Second wicket confirms notifications continue smoothly.
    await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', runs: 0, isWicket: true, wicketType: 'caught' })
      .expect(201);

    await new Promise((r) => setTimeout(r, 60));
    expect(delivered).toHaveLength(3);
  });
});
