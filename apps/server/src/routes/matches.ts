import { Router } from 'express';
import { predictionSchema, simulateSchema } from '@krikbuzz/shared';
import type { MatchSimulator } from '../cricket/simulator.js';
import type { DataStore } from '../db/store.js';
import { HttpError } from '../errors.js';
import { createAuthMiddleware } from '../middleware/auth.js';

function getMatchId(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

export function createMatchesRouter(store: DataStore, simulator: MatchSimulator): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(store);

  router.get('/', async (_req, res, next) => {
    try {
      const matches = await store.getMatches();
      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
      res.json({ match });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const rawSince = req.query.since;
      const since = rawSince === undefined || rawSince === '' ? 0 : Number(rawSince);
      if (!Number.isInteger(since) || since < 0) {
        throw new HttpError(400, 'since must be a non-negative integer');
      }

      const balls = await store.getBallsAfter(matchId, since);
      res.json({ balls });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const parsed = predictionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid prediction payload');
      }

      const matchId = getMatchId(req.params.id);
      const prediction = await store.createPrediction({
        matchId,
        userId: req.user!.id,
        innings: parsed.data.innings,
        over: parsed.data.over,
        bucket: parsed.data.bucket,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const predictions = await store.getUserPredictions(matchId, req.user!.id);
      res.json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const leaderboard = await store.getLeaderboard(matchId);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  // Admin-only endpoint: triggers deterministic/random simulation or controls loop.
  router.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      const parsed = simulateSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid simulate payload');
      }

      const matchId = getMatchId(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

      const { action, runs, extraType, isWicket, wicketType } = parsed.data;
      if (action === 'pause') {
        simulator.pause();
        return res.json({ status: 'paused', match });
      }
      if (action === 'resume') {
        simulator.resume();
        return res.json({ status: 'running', match });
      }
      if (action === 'reset') {
        const updated = await simulator.resetMatchCycle(matchId);
        return res.json({ status: 'reset', match: updated });
      }

      const result = await simulator.stepMatch(matchId, { runs, extraType, isWicket, wicketType });
      return res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
