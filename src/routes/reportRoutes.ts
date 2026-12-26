import { Router } from 'express';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole, requireAdminSession } from '../services/dashboardAuth.js';
import {
  getDailyReports,
  getMonthlyReports,
  syncMessageReports,
} from '../services/reportService.js';

const router = Router();

const dailyQuerySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'Format month harus YYYY-MM')
    .optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format from harus YYYY-MM-DD')
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Format to harus YYYY-MM-DD')
    .optional(),
  scope: z.enum(['all', 'mine']).optional(),
});

const monthlyQuerySchema = z.object({
  year: z
    .string()
    .regex(/^\d{4}$/, 'Format year harus YYYY')
    .optional(),
  scope: z.enum(['all', 'mine']).optional(),
});

function resolveReportScopeUserId(req: any, requestedScope?: 'all' | 'mine'): string | undefined {
  const ownerUserId = resolveRequestUserId(req);
  const canViewAll = !req.apiKey && isAdminRole(req.dashboardUser?.role);
  if (canViewAll && requestedScope !== 'mine') {
    return undefined;
  }
  return ownerUserId;
}

router.get('/daily', async (req, res, next) => {
  try {
    const query = dailyQuerySchema.parse({
      month: typeof req.query.month === 'string' && req.query.month.trim() ? req.query.month.trim() : undefined,
      from: typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : undefined,
      to: typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : undefined,
      scope: typeof req.query.scope === 'string' && req.query.scope.trim() ? req.query.scope.trim() : undefined,
    });

    const userId = resolveReportScopeUserId(req, query.scope);
    const result = await getDailyReports({
      month: query.month,
      from: query.from,
      to: query.to,
      userId,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
});

router.get('/monthly', async (req, res, next) => {
  try {
    const query = monthlyQuerySchema.parse({
      year: typeof req.query.year === 'string' && req.query.year.trim() ? req.query.year.trim() : undefined,
      scope: typeof req.query.scope === 'string' && req.query.scope.trim() ? req.query.scope.trim() : undefined,
    });

    const userId = resolveReportScopeUserId(req, query.scope);
    const result = await getMonthlyReports({
      year: query.year,
      userId,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    next(error);
  }
});

const MANUAL_SYNC_COOLDOWN_MS = 60_000;
let lastManualSyncAt = 0;
let manualSyncInFlight = false;

router.post('/sync', requireAdminSession, async (_req, res, next) => {
  try {
    if (manualSyncInFlight) {
      res.status(409).json({
        success: false,
        message: 'Sinkronisasi laporan sedang berjalan. Mohon tunggu hingga selesai.',
      });
      return;
    }

    const now = Date.now();
    const elapsed = now - lastManualSyncAt;
    if (elapsed < MANUAL_SYNC_COOLDOWN_MS) {
      const waitSec = Math.ceil((MANUAL_SYNC_COOLDOWN_MS - elapsed) / 1000);
      res.setHeader('Retry-After', String(waitSec));
      res.status(429).json({
        success: false,
        message: `Sinkronisasi manual dibatasi 1 kali per menit. Coba lagi dalam ${waitSec} detik.`,
      });
      return;
    }

    manualSyncInFlight = true;
    try {
      const meta = await syncMessageReports('manual');
      lastManualSyncAt = Date.now();
      res.json({
        success: true,
        message: 'Laporan statistik pesan berhasil disinkronkan ke database.',
        meta,
      });
    } finally {
      manualSyncInFlight = false;
    }
  } catch (error) {
    next(error);
  }
});

export default router;
