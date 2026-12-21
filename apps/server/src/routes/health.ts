import { Router } from 'express';
import type { DataStore } from '../db/store.js';
import type { MatchWsHub } from '../ws/hub.js';

export function createHealthRouter(store: DataStore, hub: MatchWsHub): Router {
  const router = Router();

  // Exact contract shape expected by automated tests: { "status": "ok" }
  router.get('/', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/details', (_req, res) => {
    res.json({
      status: 'ok',
      store: store.kind,
      wsClients: hub.getClientCount(),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
