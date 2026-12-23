import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type { LlmProvider } from './ai/geminiClient.js';
import type { MatchSimulator } from './cricket/simulator.js';
import type { DataStore } from './db/store.js';
import { HttpError } from './errors.js';
import type { SlidingWindowRateLimiter } from './middleware/rateLimit.js';
import type { WicketPushNotifier } from './notifications/webPush.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import type { MatchWsHub } from './ws/hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(__dirname, '../../web/dist');

export function createExpressApp(
  store: DataStore,
  hub: MatchWsHub,
  simulator: MatchSimulator,
  llm: LlmProvider,
  pushNotifier?: WicketPushNotifier,
  chatLimiter?: SlidingWindowRateLimiter,
  askLimiter?: SlidingWindowRateLimiter
) {
  const app = express();
  const hasWebBundle = fs.existsSync(path.join(WEB_DIST_DIR, 'index.html'));

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', createHealthRouter(store, hub, llm));
  app.use('/api/auth', createAuthRouter(store));
  app.use('/api/matches', createMatchesRouter(store, simulator, hub, llm, pushNotifier, chatLimiter, askLimiter));

  if (hasWebBundle) {
    app.get('/sw.js', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(WEB_DIST_DIR, 'sw.js'));
    });
    app.use(express.static(WEB_DIST_DIR));
    app.get(/^\/(?!api\/|ws$).*/, (_req, res) => {
      res.sendFile(path.join(WEB_DIST_DIR, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        service: 'Krikbuzz Live API & WebSocket Hub',
        status: 'ok',
        note: 'Web frontend (apps/web) bundle not found yet; run npm run build to generate apps/web/dist.',
      });
    });
  }

  app.use((_req, _res, next) => {
    next(new HttpError(404, 'Endpoint not found'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    console.error('[server] unhandled error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
