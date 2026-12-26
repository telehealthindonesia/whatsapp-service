import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { config } from '../config/env.js';
import { getDashboardSession, type SessionRole } from '../services/dashboardAuth.js';
import { isFirebaseEnabled } from '../services/firebaseDb.js';
import { verifyApiKey, type PublicApiKeyRecord } from '../services/apiKeyService.js';
import { redisConnection } from '../queues/redis.js';
import { logger } from '../utils/logger.js';

declare global {
  namespace Express {
    interface Request {
      apiKey?: PublicApiKeyRecord;
      apiKeyOwnerRole?: SessionRole;
      authOwnerUserId?: string;
    }
  }
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

const RATE_LIMIT_PREFIX = 'tsi:ratelimit:apikey:';

async function checkApiKeyRateLimit(apiKeyId: string, res: Response): Promise<boolean> {
  const limit = config.rateLimit.apiKeyMaxRequests;
  const windowSec = config.rateLimit.apiKeyWindowSeconds;

  if (limit <= 0 || windowSec <= 0) {
    return true;
  }

  const redisKey = `${RATE_LIMIT_PREFIX}${apiKeyId}`;
  try {
    const count = await redisConnection.incr(redisKey);
    if (count === 1) {
      await redisConnection.expire(redisKey, windowSec);
    }

    let ttl = await redisConnection.ttl(redisKey);
    if (ttl < 0) {
      await redisConnection.expire(redisKey, windowSec);
      ttl = windowSec;
    }

    const remaining = Math.max(0, limit - count);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(Date.now() / 1000) + ttl));

    if (count > limit) {
      res.setHeader('Retry-After', String(ttl));
      res.status(429).json({
        success: false,
        message: `Rate limit terlampaui (${limit} request per ${windowSec} detik). Coba lagi dalam ${ttl} detik.`,
      });
      return false;
    }

    return true;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error, apiKeyId },
      'API key rate limiter unavailable (Redis error); allowing request'
    );
    return true;
  }
}

export function resolveRequestUserId(req: Request): string {
  if (req.apiKey?.user_id) {
    return req.apiKey.user_id;
  }
  if (req.dashboardUser?.id) {
    return req.dashboardUser.id;
  }
  if (req.authOwnerUserId) {
    return req.authOwnerUserId;
  }
  const err: any = new Error('Unauthorized: Tidak dapat menentukan identitas user.');
  err.statusCode = 401;
  throw err;
}

export async function apiKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.path === '/health') {
    return next();
  }

  const dashboardUser = await getDashboardSession(req);
  if (dashboardUser) {
    req.dashboardUser = dashboardUser;
    req.authOwnerUserId = dashboardUser.id;
    return next();
  }

  const authHeader = req.headers['authorization'];
  const headerKey = req.headers['x-api-key'];
  const queryKey = config.security.allowQueryApiKey ? (req.query.apiKey as string | undefined) : undefined;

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
      if (!result.valid || !result.apiKey) {
        res.status(result.statusCode || 401).json({
          success: false,
          message: result.message || 'Unauthorized: Invalid API Key.',
        });
        return;
      }

      const allowed = await checkApiKeyRateLimit(result.apiKey.id, res);
      if (!allowed) {
        return;
      }

      req.apiKey = result.apiKey;
      req.apiKeyOwnerRole = result.ownerRole;
      req.authOwnerUserId = result.apiKey.user_id;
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
  if (!timingSafeCompare(providedKey, config.apiKey)) {
    res.status(401).json({
      success: false,
      message: 'Unauthorized: Dashboard login or a valid API Key is required.',
    });
    return;
  }

  const allowed = await checkApiKeyRateLimit('static_env_key', res);
  if (!allowed) {
    return;
  }

  req.apiKeyOwnerRole = 'super_admin';
  req.authOwnerUserId = 'super_admin';
  next();
}
