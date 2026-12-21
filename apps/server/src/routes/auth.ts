import { Router } from 'express';
import { loginSchema, signupSchema } from '@krikbuzz/shared';
import type { DataStore } from '../db/store.js';
import { HttpError } from '../errors.js';

export function createAuthRouter(store: DataStore): Router {
  const router = Router();

  router.post('/signup', async (req, res, next) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid signup payload');
      }

      const result = await store.signup(parsed.data);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, parsed.error.issues[0]?.message || 'Invalid login payload');
      }

      const result = await store.login(parsed.data);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
