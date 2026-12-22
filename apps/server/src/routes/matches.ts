import { Router } from 'express';
import { askSchema, chatSchema, predictionSchema, simulateSchema } from '@krikbuzz/shared';
import { askTheMatch } from '../ai/askMatch.js';
import type { LlmProvider } from '../ai/geminiClient.js';
import { buildGroundedMatchFacts } from '../ai/matchStats.js';
import { moderateChatMessage } from '../ai/moderator.js';
import type { MatchSimulator } from '../cricket/simulator.js';
import type { DataStore } from '../db/store.js';
import { HttpError } from '../errors.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { SlidingWindowRateLimiter } from '../middleware/rateLimit.js';
import type { MatchWsHub } from '../ws/hub.js';

function getMatchId(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
}

export function createMatchesRouter(
  store: DataStore,
  simulator: MatchSimulator,
  hub: MatchWsHub,
  llm: LlmProvider
): Router {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(store);
  const chatRateLimiter = new SlidingWindowRateLimiter(5, 10_000);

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

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const messages = await store.getChatMessages(matchId);
      res.json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const parsed = chatSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid chat message');
      }

      const matchId = getMatchId(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) throw new HttpError(404, `Match '${matchId}' not found`);

      chatRateLimiter.consume(`${matchId}:${req.user!.id}`);

      const moderation = await moderateChatMessage(parsed.data.text, llm);
      if (!moderation.allowed) {
        throw new HttpError(422, moderation.reason || 'Message blocked by moderation');
      }

      const message = await store.createChatMessage({
        matchId,
        userId: req.user!.id,
        userName: req.user!.name,
        text: parsed.data.text,
      });

      hub.broadcastRaw(matchId, { type: 'chat', matchId, message });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/ask', async (req, res, next) => {
    try {
      const parsed = askSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid question');
      }

      const matchId = getMatchId(req.params.id);
      const answer = await askTheMatch(store, llm, matchId, parsed.data.question);
      res.json({ answer });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/summary', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const summaries = await store.getInningsSummaries(matchId);
      res.json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/stats', async (req, res, next) => {
    try {
      const matchId = getMatchId(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) throw new HttpError(404, `Match '${matchId}' not found`);
      const cycleBalls = await store.getCycleBalls(matchId, match.currentCycle);
      const stats = buildGroundedMatchFacts(match, cycleBalls);
      res.json({ stats });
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
