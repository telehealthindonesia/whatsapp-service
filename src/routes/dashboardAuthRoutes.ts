import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import {
  clearDashboardSession,
  createDashboardSession,
  getDashboardAccountInfo,
  getDashboardSession,
  getDashboardSessionCookie,
  requireSuperAdminSession,
  revokeUserSessions,
  updateDashboardCredentials,
  verifyDashboardLogin,
  verifyGoogleLogin,
} from '../services/dashboardAuth.js';
import { markUserOffline } from '../services/chatService.js';
import { hasActiveSubscriptionForUser } from '../services/quotaService.js';

const router = Router();

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username atau email wajib diisi'),
  password: z.string().min(1, 'Password wajib diisi'),
});

const googleLoginSchema = z.object({
  credential: z.string().trim().min(10, 'Google ID token tidak valid'),
});

const updateCredentialsSchema = z.object({
  currentPassword: z.string().min(1, 'Password saat ini wajib diisi'),
  username: z.string().trim().min(3, 'Username minimal 3 karakter').max(64),
  newPassword: z
    .string()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined))
    .refine((val) => val === undefined || val.length >= 6, {
      message: 'Password baru minimal 6 karakter',
    }),
});

router.get('/session', async (req, res) => {
  const user = await getDashboardSession(req);
  const authenticated = user !== null;
  const hasActiveSubscription = authenticated ? await hasActiveSubscriptionForUser(user) : false;
  res.json({
    success: true,
    authenticated,
    googleClientId: config.google.clientId || null,
    ...(authenticated
      ? {
          username: user.username,
          user,
          hasActiveSubscription,
        }
      : {}),
  });
});

router.post('/login', async (req, res) => {
  const { username, password } = loginSchema.parse(req.body);
  const user = await verifyDashboardLogin(req, username, password);

  const session = await createDashboardSession(user);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Set-Cookie',
    getDashboardSessionCookie(session.token, session.maxAgeSeconds)
  );
  res.json({ success: true, message: 'Login berhasil.', user });
});

router.post('/google', async (req, res) => {
  const { credential } = googleLoginSchema.parse(req.body);
  const user = await verifyGoogleLogin(req, credential);

  const session = await createDashboardSession(user);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Set-Cookie',
    getDashboardSessionCookie(session.token, session.maxAgeSeconds)
  );
  res.json({ success: true, message: 'Login dengan Google berhasil.', user });
});

router.post('/logout', async (req, res) => {
  const user = await getDashboardSession(req);
  if (user?.id) {
    await markUserOffline(user.id);
  }
  await clearDashboardSession(req);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', getDashboardSessionCookie('', 0));
  res.json({ success: true, message: 'Dashboard logged out.' });
});

router.get('/config', requireSuperAdminSession, (_req, res) => {
  res.json({
    success: true,
    data: getDashboardAccountInfo(),
  });
});

router.put('/config', requireSuperAdminSession, async (req, res) => {
  const { currentPassword, username, newPassword } = updateCredentialsSchema.parse(req.body);
  const updated = updateDashboardCredentials(currentPassword, username, newPassword);

  // Cabut seluruh sesi Super Admin lama lalu terbitkan sesi baru untuk perangkat saat ini
  await revokeUserSessions('super_admin');
  const refreshedUser = {
    ...(req.dashboardUser!),
    username: updated.username,
  };
  const session = await createDashboardSession(refreshedUser);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Set-Cookie',
    getDashboardSessionCookie(session.token, session.maxAgeSeconds)
  );

  res.json({
    success: true,
    message: 'Akun dashboard berhasil diperbarui. Seluruh sesi lain telah dicabut.',
    data: updated,
  });
});

export default router;
