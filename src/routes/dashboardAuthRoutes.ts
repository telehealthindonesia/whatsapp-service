import { Router } from 'express';
import { z } from 'zod';
import {
  clearDashboardSession,
  createDashboardSession,
  getDashboardAccountInfo,
  getDashboardSessionCookie,
  hasDashboardSession,
  requireDashboardSession,
  updateDashboardCredentials,
  verifyDashboardLogin,
} from '../services/dashboardAuth.js';

const router = Router();

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username wajib diisi'),
  password: z.string().min(1, 'Password wajib diisi'),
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

router.get('/session', (req, res) => {
  const authenticated = hasDashboardSession(req);
  res.json({
    success: true,
    authenticated,
    ...(authenticated ? { username: getDashboardAccountInfo().username } : {}),
  });
});

router.post('/login', (req, res) => {
  const { username, password } = loginSchema.parse(req.body);
  verifyDashboardLogin(req, username, password);

  const session = createDashboardSession();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Set-Cookie',
    getDashboardSessionCookie(session.token, session.maxAgeSeconds)
  );
  res.json({ success: true, message: 'Login berhasil.' });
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
    data: getDashboardAccountInfo(),
  });
});

router.put('/config', requireDashboardSession, (req, res) => {
  const { currentPassword, username, newPassword } = updateCredentialsSchema.parse(req.body);
  const updated = updateDashboardCredentials(currentPassword, username, newPassword);
  res.json({
    success: true,
    message: 'Akun dashboard berhasil diperbarui.',
    data: updated,
  });
});

export default router;
