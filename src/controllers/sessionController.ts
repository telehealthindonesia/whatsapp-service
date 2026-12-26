import { Request, Response, NextFunction } from 'express';
import { whatsAppCore } from '../core/baileys.js';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { cleanPhoneNumber } from '../utils/phone.js';
import {
  assertActiveSubscriptionForSession,
  assertCanCreateSessionSlot,
  getUserQuotaSummary,
} from '../services/quotaService.js';
import {
  attachRuntimeState,
  createUserWaSession,
  deleteUserWaSession,
  listUserWaSessionsWithRuntime,
  renameUserWaSession,
  resolveSessionForUser,
  setDefaultUserWaSession,
} from '../services/waSessionService.js';
import { z } from 'zod';

function extractRequestedSessionId(req: Request): string | null {
  const fromQuery =
    (typeof req.query.sessionId === 'string' && req.query.sessionId.trim()) ||
    (typeof req.query.session_id === 'string' && req.query.session_id.trim()) ||
    '';
  if (fromQuery) return fromQuery;

  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body === 'object') {
    const fromBody =
      (typeof body.sessionId === 'string' && body.sessionId.trim()) ||
      (typeof body.session_id === 'string' && body.session_id.trim()) ||
      '';
    if (fromBody) return fromBody;
  }
  return null;
}

export class SessionController {
  public static async listSessions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const [sessions, quota] = await Promise.all([
        listUserWaSessionsWithRuntime(ownerUserId),
        getUserQuotaSummary(ownerUserId),
      ]);

      const maxSessions = quota.limits.max_sessions;
      const usedSlots = sessions.length;
      const canCreate =
        quota.is_bypass ||
        !quota.enforcement_enabled ||
        (quota.has_active_subscription && (maxSessions === null || usedSlots < maxSessions));

      res.json({
        success: true,
        data: sessions.map((s, idx) => ({
          ...s,
          over_quota:
            !quota.is_bypass &&
            quota.enforcement_enabled &&
            maxSessions !== null &&
            idx >= maxSessions,
        })),
        meta: {
          used_slots: usedSlots,
          connected_count: sessions.filter((s) => s.is_ready).length,
          max_sessions: maxSessions,
          can_create: canCreate,
          has_active_subscription: quota.has_active_subscription,
          is_bypass: quota.is_bypass,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async createSession(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        name: z
          .string()
          .trim()
          .min(2, 'Nama sesi minimal 2 karakter.')
          .max(60, 'Nama sesi maksimal 60 karakter.'),
      });
      const { name } = schema.parse(req.body);

      await assertCanCreateSessionSlot(ownerUserId);
      const created = await createUserWaSession(ownerUserId, name);

      res.status(201).json({
        success: true,
        message: `Sesi "${created.name}" berhasil ditambahkan.`,
        data: attachRuntimeState(created),
      });
    } catch (error) {
      next(error);
    }
  }

  public static async updateSession(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const sessionId = String(req.params.sessionId || '').trim();
      const schema = z
        .object({
          name: z
            .string()
            .trim()
            .min(2, 'Nama sesi minimal 2 karakter.')
            .max(60, 'Nama sesi maksimal 60 karakter.')
            .optional(),
          is_default: z.boolean().optional(),
        })
        .refine((d) => d.name !== undefined || d.is_default === true, {
          message: 'Isi nama baru atau is_default: true.',
        });

      const payload = schema.parse(req.body);
      let updated = payload.name
        ? await renameUserWaSession(ownerUserId, sessionId, payload.name)
        : await setDefaultUserWaSession(ownerUserId, sessionId);

      if (payload.name && payload.is_default) {
        updated = await setDefaultUserWaSession(ownerUserId, sessionId);
      }

      res.json({
        success: true,
        message: 'Sesi WhatsApp berhasil diperbarui.',
        data: attachRuntimeState(updated),
      });
    } catch (error) {
      next(error);
    }
  }

  public static async deleteSession(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const sessionId = String(req.params.sessionId || '').trim();
      const result = await deleteUserWaSession(ownerUserId, sessionId);

      res.json({
        success: true,
        message: 'Sesi WhatsApp berhasil dihapus.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const { session: meta, sessionKey } = await resolveSessionForUser(
        ownerUserId,
        extractRequestedSessionId(req)
      );
      const session = await whatsAppCore.ensureInitialized(sessionKey);
      const state = session.getState();

      res.json({
        success: true,
        data: {
          userId: ownerUserId,
          sessionId: meta.id,
          sessionName: meta.name,
          isDefault: meta.is_default,
          status: state.status,
          isReady: session.isReady(),
          user: state.user,
          lastConnectedAt: state.lastConnectedAt,
          hasQrCode: state.qrCode !== null,
          pairingCode: state.pairingCode,
          lastDisconnect: state.lastDisconnect,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getQrCode(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const { session: meta, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        extractRequestedSessionId(req)
      );
      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      const session = await whatsAppCore.ensureInitialized(sessionKey);
      const state = session.getState();

      if (state.status === 'connected') {
        res.json({
          success: false,
          message: `Sesi "${meta.name}" sudah terhubung. QR Code tidak diperlukan.`,
        });
        return;
      }

      if (state.status === 'disconnected' && state.lastDisconnect?.statusCode === 409) {
        res.status(409).json({
          success: false,
          code: 'PHONE_ALREADY_PAIRED',
          message: state.lastDisconnect.message,
        });
        return;
      }

      if (!state.qrCode) {
        res.json({
          success: false,
          message: 'QR Code belum siap. Tunggu beberapa detik atau klik Restart Socket.',
        });
        return;
      }

      if (req.query.format === 'image' && state.qrCodeDataUrl) {
        const base64Data = state.qrCodeDataUrl.replace(/^data:image\/png;base64,/, '');
        const imgBuffer = Buffer.from(base64Data, 'base64');
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': imgBuffer.length,
        });
        res.end(imgBuffer);
        return;
      }

      res.json({
        success: true,
        data: {
          userId: ownerUserId,
          sessionId: meta.id,
          sessionName: meta.name,
          qrCode: state.qrCode,
          qrCodeDataUrl: state.qrCodeDataUrl,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async requestPairingCode(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        phoneNumber: z.string().min(8, 'Phone number must be at least 8 digits'),
        sessionId: z.string().trim().optional(),
        session_id: z.string().trim().optional(),
      });

      const body = schema.parse(req.body);
      const { session: meta, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        body.sessionId || body.session_id || extractRequestedSessionId(req)
      );
      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);

      const cleaned = cleanPhoneNumber(body.phoneNumber);
      const code = await whatsAppCore.requestPairingCode(sessionKey, cleaned);

      res.json({
        success: true,
        message: 'Pairing code generated successfully',
        data: {
          userId: ownerUserId,
          sessionId: meta.id,
          sessionName: meta.name,
          phoneNumber: cleaned,
          pairingCode: code,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async restart(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const { session: meta, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        extractRequestedSessionId(req)
      );
      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      await whatsAppCore.restart(sessionKey);
      res.json({
        success: true,
        message: `Sesi "${meta.name}" sedang dimulai ulang. Silakan cek QR Code atau status sebentar lagi.`,
      });
    } catch (error) {
      next(error);
    }
  }

  public static async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const { session: meta, sessionKey } = await resolveSessionForUser(
        ownerUserId,
        extractRequestedSessionId(req)
      );
      await whatsAppCore.logout(sessionKey);
      res.json({
        success: true,
        message: `Sesi "${meta.name}" berhasil logout dan kredensial dihapus.`,
      });
    } catch (error) {
      next(error);
    }
  }
}
