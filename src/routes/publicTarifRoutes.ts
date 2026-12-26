import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { redisConnection } from '../queues/redis.js';
import { TARIF_BILLED_CYCLES, listTarifs, type ListTarifFilters } from '../services/tarifService.js';

const router = Router();

const PUBLIC_RL_PREFIX = 'tsi:ratelimit:public_tarif:';
const PUBLIC_RL_MAX = 60;
const PUBLIC_RL_WINDOW_SEC = 60;
const memoryRateLimit = new Map<string, { count: number; resetAt: number }>();

const currencySchema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .refine((val) => /^[A-Z]{3}$/.test(val), {
    message: 'Mata uang (unit) harus 3 huruf kode ISO 4217 (contoh: IDR, USD, EUR).',
  });

const billedSchema = z.enum(TARIF_BILLED_CYCLES, {
  message: 'Periode penagihan (billed) harus "monthly" atau "yearly".',
});

async function publicTarifRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const redisKey = `${PUBLIC_RL_PREFIX}${clientIp}`;

  try {
    const count = await redisConnection.incr(redisKey);
    if (count === 1) {
      await redisConnection.expire(redisKey, PUBLIC_RL_WINDOW_SEC);
    }

    let ttl = await redisConnection.ttl(redisKey);
    if (ttl < 0) {
      await redisConnection.expire(redisKey, PUBLIC_RL_WINDOW_SEC);
      ttl = PUBLIC_RL_WINDOW_SEC;
    }

    res.setHeader('X-RateLimit-Limit', String(PUBLIC_RL_MAX));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, PUBLIC_RL_MAX - count)));

    if (count > PUBLIC_RL_MAX) {
      res.setHeader('Retry-After', String(ttl));
      res.status(429).json({
        success: false,
        message: `Terlalu banyak permintaan. Coba lagi dalam ${ttl} detik.`,
      });
      return;
    }

    next();
    return;
  } catch {
    // Fallback in-memory rate limit saat Redis tidak terjangkau
  }

  const now = Date.now();
  const entry = memoryRateLimit.get(clientIp);
  if (!entry || entry.resetAt <= now) {
    memoryRateLimit.set(clientIp, { count: 1, resetAt: now + PUBLIC_RL_WINDOW_SEC * 1000 });
    next();
    return;
  }

  entry.count += 1;
  if (entry.count > PUBLIC_RL_MAX) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({
      success: false,
      message: `Terlalu banyak permintaan. Coba lagi dalam ${retryAfter} detik.`,
    });
    return;
  }

  next();
}

router.get('/', publicTarifRateLimit, async (req, res) => {
  const filters: ListTarifFilters = { is_active: true };

  if (typeof req.query.unit === 'string' && req.query.unit.trim().length > 0) {
    filters.unit = currencySchema.parse(req.query.unit);
  }
  if (typeof req.query.billed === 'string' && req.query.billed.trim().length > 0) {
    filters.billed = billedSchema.parse(req.query.billed);
  }

  const items = await listTarifs(filters);

  res.json({
    success: true,
    data: items,
    meta: {
      total: items.length,
      contact_wa: config.subscription.contactWa || null,
    },
  });
});

export default router;
