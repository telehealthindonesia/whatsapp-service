import fs from 'node:fs';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { formatToWhatsAppJid } from '../utils/phone.js';
import { messageQueue } from '../queues/messageQueue.js';
import { whatsAppCore } from '../core/baileys.js';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole } from '../services/dashboardAuth.js';
import { listContacts, type ContactRecord } from '../services/contactService.js';
import { assertSafeExternalUrl } from '../utils/urlSecurity.js';
import {
  assertActiveSubscriptionForSession,
  assertAndConsumeMessageQuota,
} from '../services/quotaService.js';
import { resolveSessionForUser } from '../services/waSessionService.js';
import {
  attachJobId,
  createOutboundMessage,
  getRecentMessages,
  isFirebaseEnabled,
  markMessageFailed,
  markMessageSent,
} from '../services/firebaseDb.js';

function ensureSessionWhatsAppPaired(
  sessionKey: string,
  sessionName: string,
  res: Response
): boolean {
  if (!whatsAppCore.isReady(sessionKey)) {
    res.status(403).json({
      success: false,
      message: `Sesi WhatsApp "${sessionName}" belum terhubung/dipairing. Silakan pairing sesi tersebut terlebih dahulu di halaman Dashboard.`,
    });
    return false;
  }
  return true;
}

function renderBroadcastTemplate(template: string, contact: ContactRecord): string {
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, contact.name || '')
    .replace(/\{\{\s*phone\s*\}\}/gi, contact.phone || '')
    .replace(/\{\{\s*email\s*\}\}/gi, contact.email || '')
    .replace(/\{\{\s*company\s*\}\}/gi, contact.company || '')
    .replace(/\{\{\s*city\s*\}\}/gi, contact.city || '')
    .replace(/\{\{\s*notes\s*\}\}/gi, contact.notes || '');
}

export class MessageController {
  public static async sendText(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        message: z.string().min(1, 'Message text cannot be empty'),
        sessionId: z.string().trim().optional(),
        session_id: z.string().trim().optional(),
        delayMs: z.number().optional(),
        immediate: z.boolean().optional(),
      });

      const body = schema.parse(req.body);
      const { session: waSession, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        body.sessionId || body.session_id
      );

      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      if (!ensureSessionWhatsAppPaired(sessionKey, waSession.name, res)) {
        return;
      }

      await assertAndConsumeMessageQuota(ownerUserId, 1);

      const jid = formatToWhatsAppJid(body.to);

      if (body.immediate) {
        const dbMessageId = await createOutboundMessage({
          userId: ownerUserId,
          remoteJid: jid,
          type: 'text',
          content: body.message,
          status: 'processing',
        });
        try {
          const sent = await whatsAppCore.sendRawMessage(
            sessionKey,
            jid,
            { text: body.message },
            { delayMs: body.delayMs }
          );
          await markMessageSent(dbMessageId, sent?.key?.id ?? null);
          res.json({
            success: true,
            message: 'Message sent immediately',
            data: sent,
            dbMessageId,
            userId: ownerUserId,
            sessionId: waSession.id,
          });
        } catch (err: any) {
          await markMessageFailed(dbMessageId, err?.message || 'Failed to send message');
          throw err;
        }
        return;
      }

      const dbMessageId = await createOutboundMessage({
        userId: ownerUserId,
        remoteJid: jid,
        type: 'text',
        content: body.message,
        status: 'queued',
      });

      const job = await messageQueue.add('send-text', {
        userId: ownerUserId,
        sessionKey,
        dbMessageId,
        type: 'text',
        to: jid,
        text: body.message,
        delayMs: body.delayMs,
      });

      await attachJobId(dbMessageId, job.id);

      res.json({
        success: true,
        message: 'Message queued successfully',
        data: {
          jobId: job.id,
          dbMessageId,
          userId: ownerUserId,
          sessionId: waSession.id,
          to: jid,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async sendMedia(req: Request, res: Response, next: NextFunction): Promise<void> {
    const uploadedFile = req.file;
    let queuedWithUploadedFile = false;

    const cleanupOrphanUpload = () => {
      if (!queuedWithUploadedFile && uploadedFile?.path) {
        try {
          if (fs.existsSync(uploadedFile.path)) {
            fs.unlinkSync(uploadedFile.path);
          }
        } catch {
          // ignore cleanup failure
        }
      }
    };

    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        type: z.enum(['image', 'document', 'video', 'audio']).default('image'),
        sessionId: z.string().trim().optional(),
        session_id: z.string().trim().optional(),
        mediaUrl: z.string().url().optional(),
        caption: z.string().optional(),
        filename: z.string().optional(),
        mimetype: z.string().optional(),
        delayMs: z.number().optional(),
      });

      const body = schema.parse(req.body);
      const { session: waSession, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        body.sessionId || body.session_id
      );

      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      if (!ensureSessionWhatsAppPaired(sessionKey, waSession.name, res)) {
        cleanupOrphanUpload();
        return;
      }

      const jid = formatToWhatsAppJid(body.to);

      if (!body.mediaUrl && !uploadedFile) {
        res.status(400).json({
          success: false,
          message: 'Either mediaUrl or an uploaded file is required',
        });
        return;
      }

      if (body.mediaUrl) {
        await assertSafeExternalUrl(body.mediaUrl);
      }

      await assertAndConsumeMessageQuota(ownerUserId, 1);

      const filename = body.filename || uploadedFile?.originalname;
      const dbMessageId = await createOutboundMessage({
        userId: ownerUserId,
        remoteJid: jid,
        type: body.type,
        content: body.caption || null,
        mediaUrl: body.mediaUrl || null,
        filename: filename || null,
        status: 'queued',
      });

      const job = await messageQueue.add('send-media', {
        userId: ownerUserId,
        sessionKey,
        dbMessageId,
        type: body.type,
        to: jid,
        mediaUrl: body.mediaUrl,
        mediaPath: uploadedFile?.path,
        caption: body.caption,
        filename,
        mimetype: body.mimetype || uploadedFile?.mimetype,
        delayMs: body.delayMs,
      });
      queuedWithUploadedFile = true;

      await attachJobId(dbMessageId, job.id);

      res.json({
        success: true,
        message: 'Media message queued successfully',
        data: {
          jobId: job.id,
          dbMessageId,
          userId: ownerUserId,
          to: jid,
          type: body.type,
        },
      });
    } catch (error) {
      cleanupOrphanUpload();
      next(error);
    }
  }

  public static async sendLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        latitude: z.number(),
        longitude: z.number(),
        sessionId: z.string().trim().optional(),
        session_id: z.string().trim().optional(),
        name: z.string().optional(),
        address: z.string().optional(),
        delayMs: z.number().optional(),
      });

      const body = schema.parse(req.body);
      const { session: waSession, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        body.sessionId || body.session_id
      );

      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      if (!ensureSessionWhatsAppPaired(sessionKey, waSession.name, res)) {
        return;
      }

      await assertAndConsumeMessageQuota(ownerUserId, 1);

      const jid = formatToWhatsAppJid(body.to);

      const dbMessageId = await createOutboundMessage({
        userId: ownerUserId,
        remoteJid: jid,
        type: 'location',
        content: body.name || body.address || `${body.latitude},${body.longitude}`,
        status: 'queued',
      });

      const job = await messageQueue.add('send-location', {
        userId: ownerUserId,
        sessionKey,
        dbMessageId,
        type: 'location',
        to: jid,
        location: {
          latitude: body.latitude,
          longitude: body.longitude,
          name: body.name,
          address: body.address,
        },
        delayMs: body.delayMs,
      });

      await attachJobId(dbMessageId, job.id);

      res.json({
        success: true,
        message: 'Location message queued successfully',
        data: {
          jobId: job.id,
          dbMessageId,
          userId: ownerUserId,
          to: jid,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getQueueStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const counts = await messageQueue.getJobCounts(
        'waiting',
        'active',
        'completed',
        'failed',
        'delayed'
      );
      res.json({
        success: true,
        data: counts,
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getHistory(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const limit = parseInt(String(req.query.limit || '50'), 10);
      const phone =
        typeof req.query.phone === 'string' && req.query.phone.trim()
          ? req.query.phone.trim().replace(/\D/g, '')
          : undefined;

      const rawStartAt =
        typeof req.query.startAt === 'string' && req.query.startAt.trim() !== ''
          ? Number(req.query.startAt)
          : undefined;
      const rawEndAt =
        typeof req.query.endAt === 'string' && req.query.endAt.trim() !== ''
          ? Number(req.query.endAt)
          : undefined;

      let startAt =
        typeof rawStartAt === 'number' && Number.isFinite(rawStartAt) && rawStartAt >= 0
          ? rawStartAt
          : undefined;
      let endAt =
        typeof rawEndAt === 'number' && Number.isFinite(rawEndAt) && rawEndAt >= 0
          ? rawEndAt
          : undefined;

      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      if (startAt === undefined && endAt === undefined && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
        const [yearStr, monthStr, dayStr] = dateParam.split('-');
        const year = Number(yearStr);
        const month = Number(monthStr);
        const day = Number(dayStr);

        const rawTzOffset =
          typeof req.query.tzOffset === 'string' && req.query.tzOffset.trim() !== ''
            ? Number(req.query.tzOffset)
            : undefined;

        if (typeof rawTzOffset === 'number' && Number.isFinite(rawTzOffset)) {
          startAt = Date.UTC(year, month - 1, day, 0, 0, 0, 0) + rawTzOffset * 60_000;
          endAt = Date.UTC(year, month - 1, day, 23, 59, 59, 999) + rawTzOffset * 60_000;
        } else {
          const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
          const dayEnd = new Date(year, month - 1, day, 23, 59, 59, 999);
          if (!Number.isNaN(dayStart.getTime()) && !Number.isNaN(dayEnd.getTime())) {
            startAt = dayStart.getTime();
            endAt = dayEnd.getTime();
          }
        }
      }

      if (startAt !== undefined && endAt !== undefined && startAt > endAt) {
        res.status(400).json({
          success: false,
          message: 'Parameter rentang tanggal tidak valid (startAt lebih besar dari endAt).',
        });
        return;
      }

      // API Key atau non-admin hanya melihat riwayat pesan miliknya sendiri
      const canViewAll = !req.apiKey && isAdminRole(req.dashboardUser?.role);
      const scopeUserId = canViewAll && req.query.scope === 'all' ? undefined : ownerUserId;

      const messages = await getRecentMessages(
        Number.isNaN(limit) ? 50 : limit,
        phone,
        scopeUserId,
        startAt !== undefined || endAt !== undefined ? { startAt, endAt } : undefined
      );
      res.json({
        success: true,
        firebaseEnabled: isFirebaseEnabled(),
        data: messages,
      });
    } catch (error) {
      next(error);
    }
  }

  public static async broadcast(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z
        .object({
          template: z.string().trim().min(1, 'Isi pesan template wajib diisi').max(4096),
          sessionId: z.string().trim().optional(),
          session_id: z.string().trim().optional(),
          tag: z.string().trim().optional(),
          groupId: z.string().trim().optional(),
          groupIds: z.array(z.string().trim().min(1)).optional(),
          contactIds: z.array(z.string().trim().min(1)).optional(),
          allContacts: z.boolean().optional(),
          includeUnsubscribed: z.boolean().optional(),
          scheduledAt: z
            .string()
            .trim()
            .optional()
            .transform((val) => (val && val.length > 0 ? val : undefined))
            .refine((val) => val === undefined || !Number.isNaN(Date.parse(val)), {
              message: 'Format scheduledAt tidak valid (gunakan ISO-8601).',
            }),
          delayMs: z.number().int().min(500).max(60000).optional(),
        })
        .refine(
          (data) =>
            Boolean(data.allContacts) ||
            Boolean(data.tag && data.tag.length > 0) ||
            Boolean(data.groupId && data.groupId.length > 0) ||
            Boolean(data.groupIds && data.groupIds.length > 0) ||
            Boolean(data.contactIds && data.contactIds.length > 0),
          { message: 'Pilih target broadcast: groupIds, groupId, tag, contactIds, atau allContacts: true.' }
        );

      const body = schema.parse(req.body);
      const { session: waSession, sessionKey, slotIndex } = await resolveSessionForUser(
        ownerUserId,
        body.sessionId || body.session_id
      );

      await assertActiveSubscriptionForSession(ownerUserId, slotIndex);
      if (!ensureSessionWhatsAppPaired(sessionKey, waSession.name, res)) {
        return;
      }

      const allUserContacts = await listContacts(ownerUserId);
      let matched: ContactRecord[];

      const targetGroupIds = new Set<string>();
      if (body.groupId) targetGroupIds.add(body.groupId);
      if (body.groupIds) {
        for (const gid of body.groupIds) targetGroupIds.add(gid);
      }

      if (body.contactIds && body.contactIds.length > 0) {
        const wanted = new Set(body.contactIds);
        matched = allUserContacts.filter((c) => wanted.has(c.id));
      } else if (targetGroupIds.size > 0) {
        const tagFilter = body.tag?.toLowerCase() || '';
        matched = allUserContacts.filter((c) => {
          const inGroup = c.group_ids.some((gid) => targetGroupIds.has(gid));
          if (!inGroup) return false;
          if (tagFilter && !c.tags.includes(tagFilter)) return false;
          return true;
        });
      } else if (body.tag) {
        const tagFilter = body.tag.toLowerCase();
        matched = allUserContacts.filter((c) => c.tags.includes(tagFilter));
      } else {
        matched = allUserContacts;
      }

      // Deduplikasi berdasarkan nomor telepon & lewati contact opt-out (DND) kecuali diminta eksplisit
      const seenPhones = new Set<string>();
      let skippedUnsubscribed = 0;
      const recipients: ContactRecord[] = [];

      for (const c of matched) {
        if (!body.includeUnsubscribed && c.is_unsubscribed) {
          skippedUnsubscribed++;
          continue;
        }
        if (seenPhones.has(c.phone)) continue;
        seenPhones.add(c.phone);
        recipients.push(c);
      }

      if (recipients.length === 0) {
        res.status(400).json({
          success: false,
          message:
            skippedUnsubscribed > 0
              ? `Semua contact target (${skippedUnsubscribed}) berstatus Opt-out (DND) sehingga tidak ada penerima aktif.`
              : 'Tidak ada contact yang cocok dengan target broadcast.',
        });
        return;
      }

      await assertAndConsumeMessageQuota(ownerUserId, recipients.length, { isBroadcast: true });

      const scheduledMs = body.scheduledAt ? Date.parse(body.scheduledAt) : null;
      const queueDelayMs = scheduledMs ? Math.max(0, scheduledMs - Date.now()) : 0;

      const jobIds: string[] = [];
      for (const contact of recipients) {
        const jid = formatToWhatsAppJid(contact.phone);
        const renderedMessage = renderBroadcastTemplate(body.template, contact);

        const dbMessageId = await createOutboundMessage({
          userId: ownerUserId,
          remoteJid: jid,
          type: 'text',
          content: renderedMessage,
          status: 'queued',
        });

        const job = await messageQueue.add(
          'broadcast-text',
          {
            userId: ownerUserId,
            sessionKey,
            dbMessageId,
            type: 'text',
            to: jid,
            text: renderedMessage,
            delayMs: body.delayMs,
          },
          queueDelayMs > 0 ? { delay: queueDelayMs } : undefined
        );

        await attachJobId(dbMessageId, job.id);
        if (job.id) jobIds.push(String(job.id));
      }

      const skippedNote =
        skippedUnsubscribed > 0 ? ` (${skippedUnsubscribed} contact Opt-out dilewati)` : '';

      res.json({
        success: true,
        message:
          queueDelayMs > 0
            ? `Broadcast ke ${recipients.length} contact dijadwalkan pada ${new Date(scheduledMs!).toISOString()}${skippedNote}.`
            : `Broadcast ke ${recipients.length} contact berhasil dimasukkan ke antrean${skippedNote}.`,
        data: {
          userId: ownerUserId,
          totalRecipients: recipients.length,
          skippedUnsubscribed,
          scheduledAt: scheduledMs ? new Date(scheduledMs).toISOString() : null,
          delayBeforeStartMs: queueDelayMs,
          jobIds,
        },
      });
    } catch (error) {
      next(error);
    }
  }
}
