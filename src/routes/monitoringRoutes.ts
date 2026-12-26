import { Router } from 'express';
import { z } from 'zod';
import { requireAdminSession } from '../services/dashboardAuth.js';
import { whatsAppCore } from '../core/baileys.js';
import { messageQueue } from '../queues/messageQueue.js';
import { webhookQueue } from '../queues/webhookQueue.js';
import { listUsers } from '../services/userService.js';
import { listApiKeys } from '../services/apiKeyService.js';
import { listAllWaSessions } from '../services/waSessionService.js';
import { getRecentMessages, isFirebaseEnabled } from '../services/firebaseDb.js';

const router = Router();

// Monitoring hanya dapat diakses oleh Super Admin & Admin
router.use(requireAdminSession);

router.get('/overview', async (_req, res) => {
  const firebaseActive = isFirebaseEnabled();

  const [msgCounts, webhookCounts, dbUsers, apiKeys, recentMessages, waSessions] = await Promise.all([
    messageQueue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
    webhookQueue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
    firebaseActive ? listUsers().catch(() => []) : Promise.resolve([]),
    firebaseActive ? listApiKeys().catch(() => []) : Promise.resolve([]),
    firebaseActive ? getRecentMessages(200).catch(() => []) : Promise.resolve([]),
    listAllWaSessions().catch(() => []),
  ]);

  const liveSessions = whatsAppCore.listAllSessions();
  const sessionByKey = new Map(liveSessions.map((s) => [s.userId, s]));
  const waSessionByKey = new Map(waSessions.map((s) => [s.session_key, s]));
  const userById = new Map(dbUsers.map((u) => [u.id, u]));

  // Gabungkan Super Admin + seluruh user dari DB + seluruh sesi multi-device aktif
  const userRows: Array<{
    userId: string;
    ownerUserId?: string;
    sessionName?: string;
    name: string;
    email: string | null;
    role: string;
    accountStatus: string;
    waStatus: string;
    isReady: boolean;
    waNumber: string | null;
    waName: string | null;
    lastConnectedAt: string | null;
    hasCredentials: boolean;
  }> = [];

  const seenSessionKeys = new Set<string>();

  // 1. Default Super Admin
  const superAdminSession = sessionByKey.get('super_admin');
  const superAdminRec = waSessionByKey.get('super_admin');
  seenSessionKeys.add('super_admin');
  userRows.push({
    userId: 'super_admin',
    ownerUserId: 'super_admin',
    sessionName: superAdminRec?.name || 'Sesi Utama',
    name: 'Super Admin',
    email: null,
    role: 'super_admin',
    accountStatus: 'active',
    waStatus: superAdminSession?.status || 'disconnected',
    isReady: superAdminSession?.isReady || false,
    waNumber: superAdminSession?.waUser?.id?.split(':')[0] || superAdminRec?.wa_phone || null,
    waName: superAdminSession?.waUser?.name || superAdminRec?.wa_name || null,
    lastConnectedAt: superAdminSession?.lastConnectedAt || null,
    hasCredentials: superAdminSession?.hasCredentials || false,
  });

  // 2. Semua user dinamis di DB (sesi default / legacy key = u.id)
  for (const u of dbUsers) {
    seenSessionKeys.add(u.id);
    const s = sessionByKey.get(u.id);
    const rec = waSessionByKey.get(u.id);
    userRows.push({
      userId: u.id,
      ownerUserId: u.id,
      sessionName: rec?.name || 'Sesi Utama',
      name: rec ? `${u.name} (${rec.name})` : u.name,
      email: u.email,
      role: u.role,
      accountStatus: u.status,
      waStatus: s?.status || 'disconnected',
      isReady: s?.isReady || false,
      waNumber: s?.waUser?.id?.split(':')[0] || rec?.wa_phone || null,
      waName: s?.waUser?.name || rec?.wa_name || null,
      lastConnectedAt: s?.lastConnectedAt || null,
      hasCredentials: s?.hasCredentials || false,
    });
  }

  // 3. Sesi tambahan multi-sesi yang terdaftar di DB (session_key = ses_...)
  for (const rec of waSessions) {
    if (seenSessionKeys.has(rec.session_key)) continue;
    seenSessionKeys.add(rec.session_key);
    const s = sessionByKey.get(rec.session_key);
    const owner = userById.get(rec.user_id);
    const isSuper = rec.user_id === 'super_admin';
    userRows.push({
      userId: rec.session_key,
      ownerUserId: rec.user_id,
      sessionName: rec.name,
      name: isSuper
        ? `Super Admin (${rec.name})`
        : owner
          ? `${owner.name} (${rec.name})`
          : `${rec.user_id} (${rec.name})`,
      email: owner?.email || null,
      role: isSuper ? 'super_admin' : owner?.role || 'unknown',
      accountStatus: isSuper ? 'active' : owner?.status || 'unknown',
      waStatus: s?.status || 'disconnected',
      isReady: s?.isReady || false,
      waNumber: s?.waUser?.id?.split(':')[0] || rec.wa_phone || null,
      waName: s?.waUser?.name || rec.wa_name || null,
      lastConnectedAt: s?.lastConnectedAt || null,
      hasCredentials: s?.hasCredentials || false,
    });
  }

  // 4. Sesi lain yang mungkin ada di memory/disk tapi user/record-nya sudah dihapus
  for (const s of liveSessions) {
    if (seenSessionKeys.has(s.userId)) continue;
    userRows.push({
      userId: s.userId,
      ownerUserId: whatsAppCore.getSessionOwner(s.userId),
      name: s.userId,
      email: null,
      role: 'unknown',
      accountStatus: 'unknown',
      waStatus: s.status,
      isReady: s.isReady,
      waNumber: s.waUser?.id?.split(':')[0] || null,
      waName: s.waUser?.name || null,
      lastConnectedAt: s.lastConnectedAt,
      hasCredentials: s.hasCredentials,
    });
  }

  // Urutkan: connected di atas, lalu qr_ready/connecting, lalu disconnected
  const statusWeight: Record<string, number> = {
    connected: 0,
    qr_ready: 1,
    connecting: 2,
    disconnected: 3,
  };
  userRows.sort((a, b) => (statusWeight[a.waStatus] ?? 9) - (statusWeight[b.waStatus] ?? 9));

  const apiKeyStats = {
    total: apiKeys.length,
    active: apiKeys.filter((k) => k.status === 'active' && !k.is_expired).length,
    expired: apiKeys.filter((k) => k.is_expired).length,
    pending: apiKeys.filter((k) => k.status === 'pending').length,
    suspend: apiKeys.filter((k) => k.status === 'suspend').length,
    revoke: apiKeys.filter((k) => k.status === 'revoke').length,
  };

  const recentApiKeys = [...apiKeys]
    .sort((a, b) => Date.parse(b.last_used_at || '1970-01-01') - Date.parse(a.last_used_at || '1970-01-01'))
    .slice(0, 15);

  const messageStats = {
    sampled: recentMessages.length,
    sent: recentMessages.filter((m) => m.status === 'sent' || m.status === 'delivered' || m.status === 'read' || m.status === 'played').length,
    received: recentMessages.filter((m) => m.direction === 'inbound').length,
    failed: recentMessages.filter((m) => m.status === 'failed').length,
    queued: recentMessages.filter((m) => m.status === 'queued' || m.status === 'processing').length,
  };

  res.json({
    success: true,
    data: {
      timestamp: new Date().toISOString(),
      firebaseEnabled: firebaseActive,
      summary: {
        totalUsers: dbUsers.length + 1,
        activeUsers: dbUsers.filter((u) => u.status === 'active').length + 1,
        pendingUsers: dbUsers.filter((u) => u.status === 'pending').length,
        connectedSessions: userRows.filter((r) => r.isReady).length,
        totalSessionsLoaded: liveSessions.length,
      },
      queues: {
        messages: msgCounts,
        webhooks: webhookCounts,
      },
      apiKeys: {
        stats: apiKeyStats,
        recent: recentApiKeys,
      },
      messages: messageStats,
      sessions: userRows,
    },
  });
});

const sessionUserIdSchema = z
  .string()
  .regex(/^(super_admin|usr_[a-f0-9]{16}|ses_[a-f0-9]{16})$/, 'Format ID sesi tidak valid.');

function isSuperAdminTargetSession(sessionKey: string): boolean {
  return sessionKey === 'super_admin' || whatsAppCore.getSessionOwner(sessionKey) === 'super_admin';
}

router.post('/sessions/:userId/restart', async (req, res) => {
  const userId = sessionUserIdSchema.parse(String(req.params.userId));
  if (isSuperAdminTargetSession(userId) && req.dashboardUser?.role !== 'super_admin') {
    res.status(403).json({
      success: false,
      message: 'Forbidden: Hanya Super Admin yang dapat me-restart sesi WhatsApp milik Super Admin.',
    });
    return;
  }
  await whatsAppCore.restart(userId);
  res.json({
    success: true,
    message: `Sesi WhatsApp untuk user ${userId} sedang di-restart.`,
  });
});

router.delete('/sessions/:userId/logout', async (req, res) => {
  const userId = sessionUserIdSchema.parse(String(req.params.userId));
  if (isSuperAdminTargetSession(userId) && req.dashboardUser?.role !== 'super_admin') {
    res.status(403).json({
      success: false,
      message: 'Forbidden: Hanya Super Admin yang dapat me-logout sesi WhatsApp milik Super Admin.',
    });
    return;
  }
  await whatsAppCore.logout(userId);
  res.json({
    success: true,
    message: `Sesi WhatsApp untuk user ${userId} berhasil di-logout.`,
  });
});

export default router;
