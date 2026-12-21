import type { PublicUser, UserRole } from '@krikbuzz/shared';
import type { NextFunction, Request, Response } from 'express';
import type { DataStore } from '../db/store.js';
import { HttpError } from '../errors.js';

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export function createAuthMiddleware(store: DataStore) {
  const requireAuth = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        throw new HttpError(401, 'Missing Authorization Bearer token');
      }

      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new HttpError(401, 'Empty bearer token');
      }

      // Always verify and hydrate role server-side from DataStore/Supabase profiles.
      req.user = await store.verifyToken(token);
      next();
    } catch (err) {
      next(err);
    }
  };

  const requireRole = (role: UserRole) => {
    return (req: Request, _res: Response, next: NextFunction) => {
      if (!req.user) {
        return next(new HttpError(401, 'Authentication required'));
      }
      if (req.user.role !== role) {
        return next(new HttpError(403, `Requires '${role}' role`));
      }
      next();
    };
  };

  return { requireAuth, requireRole };
}
