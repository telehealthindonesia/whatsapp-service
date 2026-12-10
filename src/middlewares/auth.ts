import { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';
import { hasDashboardSession } from '../services/dashboardAuth.js';

export function apiKeyAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/health' || hasDashboardSession(req)) {
    return next();
  }

  const authHeader = req.headers['authorization'];
  const headerKey = req.headers['x-api-key'];
  const queryKey = req.query.apiKey as string | undefined;

  let providedKey: string | undefined;

  if (headerKey && typeof headerKey === 'string') {
    providedKey = headerKey;
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    providedKey = authHeader.substring(7);
  } else if (queryKey) {
    providedKey = queryKey;
  }

  if (!providedKey || providedKey !== config.apiKey) {
    res.status(401).json({
      success: false,
      message: 'Unauthorized: Dashboard login or a valid API Key is required.',
    });
    return;
  }

  next();
}
