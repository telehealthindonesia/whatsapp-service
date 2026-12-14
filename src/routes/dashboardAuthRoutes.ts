import { Router } from 'express';
import { z } from 'zod';
import {
  clearDashboardSession,
  consumeDashboardOtp,
  createDashboardSession,
  getDashboardSessionCookie,
  getDashboardSettings,
  hasDashboardSession,
  isTelegramConfigured,
  requestDashboardOtp,
  requireDashboardSession,
  updateDashboardSettings,
} from '../services/dashboardAuth.js';

const router = Router();

const verifyOtpSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'OTP must contain 6 digits'),
});

const updateSettingsSchema = z.object({
  telegramChatId: z.string().regex(/^-?\d+$/, 'Telegram Chat ID must be numeric'),
  otpTtlSeconds: z.number().int().min(60).max(900),
  code: z.string().regex(/^\d{6}$/, 'OTP must contain 6 digits'),
});

router.get('/session', (req, res) => {
  res.json({ success: true, authenticated: hasDashboardSession(req) });
});

router.post('/request-otp', async (_req, res) => {
  await requestDashboardOtp();
  res.status(202).json({
    success: true,
    message: 'OTP sent to the configured Telegram account.',
  });
});

router.post('/verify-otp', (req, res) => {
  const { code } = verifyOtpSchema.parse(req.body);
  consumeDashboardOtp(code);

  const session = createDashboardSession();
  res.setHeader(
    'Set-Cookie',
    getDashboardSessionCookie(session.token, session.maxAgeSeconds)
  );
  res.json({ success: true });
});

router.post('/logout', (req, res) => {
  clearDashboardSession(req);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', getDashboardSessionCookie('', 0));
  res.json({ success: true, message: 'Dashboard logged out.' });
});

router.get('/config', requireDashboardSession, (_req, res) => {
  res.json({
    success: true,
    data: {
      ...getDashboardSettings(),
      telegramBotConfigured: isTelegramConfigured(),
    },
  });
});

router.put('/config', requireDashboardSession, (req, res) => {
  const { code, ...nextSettings } = updateSettingsSchema.parse(req.body);
  consumeDashboardOtp(code);
  updateDashboardSettings(nextSettings);
  res.json({
    success: true,
    message: 'Dashboard OTP settings saved.',
    data: getDashboardSettings(),
  });
});

export default router;
