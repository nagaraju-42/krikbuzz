import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasSupabaseConfig, loadConfig } from './config/env.js';
import { GeminiClient, NoopLlmProvider, type LlmProvider } from './ai/geminiClient.js';
import { MemoryStore } from './db/memoryStore.js';
import type { DataStore } from './db/store.js';
import { SupabaseStore } from './db/supabaseStore.js';
import { MatchSimulator } from './cricket/simulator.js';
import { createExpressApp } from './app.js';
import { MatchWsHub } from './ws/hub.js';
import { LocalPubSub, RedisPubSubBus, type PubSubBus } from './ws/pubsub.js';
import { SlidingWindowRateLimiter } from './middleware/rateLimit.js';
import { WicketPushNotifier } from './notifications/webPush.js';

export interface ServerRuntime {
  httpServer: http.Server;
  store: DataStore;
  hub: MatchWsHub;
  simulator: MatchSimulator;
  llm: LlmProvider;
  pushNotifier: WicketPushNotifier;
  close(): Promise<void>;
}

export async function createServerRuntime(options?: {
  store?: DataStore;
  bus?: PubSubBus;
  llm?: LlmProvider;
  pushNotifier?: WicketPushNotifier;
  instanceId?: string;
  startDemoLoop?: boolean;
  ballIntervalMs?: number;
  oversPerInnings?: number;
}): Promise<ServerRuntime> {
  const cfg = loadConfig();
  const instanceId = options?.instanceId ?? cfg.instanceId;
  const store: DataStore =
    options?.store ?? (hasSupabaseConfig(cfg) ? new SupabaseStore(cfg) : new MemoryStore());
  const llm: LlmProvider =
    options?.llm ??
    (cfg.geminiApiKey ? new GeminiClient(cfg.geminiApiKey, cfg.geminiModel) : new NoopLlmProvider());
  const bus: PubSubBus =
    options?.bus ??
    (cfg.redisUrl ? new RedisPubSubBus(cfg.redisUrl, instanceId, cfg.redisForcePublish) : new LocalPubSub());
  const pushNotifier =
    options?.pushNotifier ??
    new WicketPushNotifier(cfg.vapidPublicKey, cfg.vapidPrivateKey, cfg.vapidSubject);

  if (store.kind === 'memory' && !options?.store) {
    console.warn('[boot] SUPABASE_* env vars not set — running with in-memory store (dev/test mode)');
  }

  await store.ensureMatch({
    id: 'demo',
    title: 'Mumbai Strikers vs Bengaluru Royals — Live T20',
    teamA: 'Mumbai Strikers',
    teamB: 'Bengaluru Royals',
    oversPerInnings: options?.oversPerInnings ?? cfg.demoOversPerInnings,
  });

  // Ensure demo fan & admin logins exist in both dev memory store and live Supabase mode.
  await store.ensureSeedUser({
    email: cfg.seedAdminEmail,
    password: cfg.seedAdminPassword,
    name: cfg.seedAdminName,
    role: 'admin',
  });
  await store.ensureSeedUser({
    email: cfg.seedFanEmail,
    password: cfg.seedFanPassword,
    name: cfg.seedFanName,
    role: 'fan',
  });

  // Create HTTP server first so Express and native /ws share the exact same port.
  let expressHandler: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | null = null;
  const httpServer = http.createServer((req, res) => {
    expressHandler?.(req, res);
  });

  const hub = new MatchWsHub(httpServer, store, { bus, instanceId });
  const chatLimiter = new SlidingWindowRateLimiter(
    5,
    10_000,
    bus.kind === 'redis' ? cfg.redisUrl : undefined
  );
  const askLimiter = new SlidingWindowRateLimiter(
    30,
    60_000,
    bus.kind === 'redis' ? cfg.redisUrl : undefined
  );
  const simulator = new MatchSimulator(
    store,
    hub,
    options?.ballIntervalMs ?? cfg.demoBallIntervalMs,
    llm,
    pushNotifier
  );
  const app = createExpressApp(store, hub, simulator, llm, pushNotifier, chatLimiter, askLimiter);
  expressHandler = app;

  if (options?.startDemoLoop ?? cfg.demoSimulatorEnabled) {
    simulator.startDemoLoop('demo');
  }

  return {
    httpServer,
    store,
    hub,
    simulator,
    llm,
    pushNotifier,
    async close() {
      simulator.stop();
      await hub.close();
      await Promise.all([chatLimiter.close(), askLimiter.close()]);
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  import.meta.url.toLowerCase() === pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase();
if (isEntrypoint) {
  const cfg = loadConfig();
  createServerRuntime()
    .then(({ httpServer, store }) => {
      httpServer.listen(cfg.port, '0.0.0.0', () => {
        console.log(`[krikbuzz] listening on http://0.0.0.0:${cfg.port} (store=${store.kind})`);
      });
    })
    .catch((err) => {
      console.error('[krikbuzz] fatal startup error:', err);
      process.exit(1);
    });
}
