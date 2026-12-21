import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type { MatchSimulator } from './cricket/simulator.js';
import type { DataStore } from './db/store.js';
import { HttpError } from './errors.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import type { MatchWsHub } from './ws/hub.js';

export function createExpressApp(store: DataStore, hub: MatchWsHub, simulator: MatchSimulator) {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', createHealthRouter(store, hub));
  app.use('/api/auth', createAuthRouter(store));
  app.use('/api/matches', createMatchesRouter(store, simulator, hub));

  app.use((_req, _res, next) => {
    next(new HttpError(404, 'Endpoint not found'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[server] unhandled error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
