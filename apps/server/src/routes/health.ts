import { Router } from 'express';
import type { LlmProvider } from '../ai/geminiClient.js';
import type { DataStore } from '../db/store.js';
import type { MatchWsHub } from '../ws/hub.js';

export function createHealthRouter(store: DataStore, hub: MatchWsHub, llm?: LlmProvider): Router {
  const router = Router();

  // Exact contract shape expected by automated tests: { "status": "ok" }
  router.get('/', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/details', (_req, res) => {
    res.json({
      status: 'ok',
      store: store.kind,
      instanceId: hub.instanceId,
      pubsub: hub.getPubSubKind(),
      llmEnabled: Boolean(llm?.enabled),
      wsClients: hub.getClientCount(),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
