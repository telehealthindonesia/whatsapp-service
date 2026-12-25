import { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';
import { hasDashboardSession } from '../services/dashboardAuth.js';
import { isFirebaseEnabled } from '../services/firebaseDb.js';
import { verifyApiKey, type PublicApiKeyRecord } from '../services/apiKeyService.js';
import { logger } from '../utils/logger.js';

declare global {
  namespace Express {
    interface Request {
      apiKey?: PublicApiKeyRecord;
    }
  }
}

export async function apiKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.path === '/health' || hasDashboardSession(req)) {
    return next();
  }

  const authHeader = req.headers['authorization'];
  const headerKey = req.headers['x-api-key'];
  const queryKey = req.query.apiKey as string | undefined;

  let providedKey: string | undefined;

  if (headerKey && typeof headerKey === 'string') {
    providedKey = headerKey.trim();
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    providedKey = authHeader.substring(7).trim();
  } else if (queryKey) {
    providedKey = queryKey.trim();
  }

  if (!providedKey) {
    res.status(401).json({
      success: false,
      message: 'Unauthorized: Dashboard login or a valid API Key is required.',
    });
    return;
  }

  // Validate against dynamic API keys stored in Firebase Realtime Database
  if (isFirebaseEnabled()) {
    try {
      const result = await verifyApiKey(providedKey);
      if (!result.valid) {
        res.status(result.statusCode || 401).json({
          success: false,
          message: result.message || 'Unauthorized: Invalid API Key.',
        });
        return;
      }

      req.apiKey = result.apiKey;
      next();
      return;
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? error.message : error },
        'Failed to validate dynamic API Key against database'
      );
      res.status(503).json({
        success: false,
        message: 'Service Unavailable: Unable to verify API Key right now.',
      });
      return;
    }
  }

  // Fallback to static API_KEY from .env only when Firebase DB is not configured
  if (providedKey !== config.apiKey) {
    res.status(401).json({
      success: false,
      message: 'Unauthorized: Dashboard login or a valid API Key is required.',
    });
    return;
  }

  next();
}
