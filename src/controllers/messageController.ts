import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { formatToWhatsAppJid } from '../utils/phone.js';
import { messageQueue } from '../queues/messageQueue.js';
import { whatsAppCore } from '../core/baileys.js';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole } from '../services/dashboardAuth.js';
import { listContacts, type ContactRecord } from '../services/contactService.js';
import { assertSafeExternalUrl } from '../utils/urlSecurity.js';
import { assertAndConsumeMessageQuota } from '../services/quotaService.js';
import {
  attachJobId,
  createOutboundMessage,
  getRecentMessages,
  isFirebaseEnabled,
  markMessageFailed,
  markMessageSent,
} from '../services/firebaseDb.js';

function ensureUserWhatsAppPaired(ownerUserId: string, res: Response): boolean {
  if (!whatsAppCore.isReady(ownerUserId)) {
    res.status(403).json({
      success: false,
      message:
        'WhatsApp milik akun Anda belum terhubung/dipairing. Pengiriman pesan melalui API hanya diperbolehkan menggunakan nomor WhatsApp yang sudah Anda pairing sendiri.',
    });
    return false;
  }
  return true;
}

function renderBroadcastTemplate(template: string, contact: ContactRecord): string {
  return template
    .replace(/\{\{\s*name\s*\}\}/gi, contact.name || '')
    .replace(/\{\{\s*phone\s*\}\}/gi, contact.phone || '')
    .replace(/\{\{\s*email\s*\}\}/gi, contact.email || '');
}

export class MessageController {
  public static async sendText(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        message: z.string().min(1, 'Message text cannot be empty'),
        delayMs: z.number().optional(),
        immediate: z.boolean().optional(),
      });

      const body = schema.parse(req.body);

      if (!ensureUserWhatsAppPaired(ownerUserId, res)) {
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
            ownerUserId,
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
          to: jid,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async sendMedia(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        type: z.enum(['image', 'document', 'video', 'audio']).default('image'),
        mediaUrl: z.string().url().optional(),
        caption: z.string().optional(),
        filename: z.string().optional(),
        mimetype: z.string().optional(),
        delayMs: z.number().optional(),
      });

      const body = schema.parse(req.body);

      if (!ensureUserWhatsAppPaired(ownerUserId, res)) {
        return;
      }

      const jid = formatToWhatsAppJid(body.to);
      const uploadedFile = req.file;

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
        name: z.string().optional(),
        address: z.string().optional(),
        delayMs: z.number().optional(),
      });

      const body = schema.parse(req.body);

      if (!ensureUserWhatsAppPaired(ownerUserId, res)) {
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

      // API Key atau non-admin hanya melihat riwayat pesan miliknya sendiri
      const canViewAll = !req.apiKey && isAdminRole(req.dashboardUser?.role);
      const scopeUserId = canViewAll && req.query.scope === 'all' ? undefined : ownerUserId;

      const messages = await getRecentMessages(
        Number.isNaN(limit) ? 50 : limit,
        phone,
        scopeUserId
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
          tag: z.string().trim().optional(),
          contactIds: z.array(z.string().trim().min(1)).optional(),
          allContacts: z.boolean().optional(),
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
            Boolean(data.contactIds && data.contactIds.length > 0),
          { message: 'Pilih target broadcast: tag, contactIds, atau allContacts: true.' }
        );

      const body = schema.parse(req.body);

      if (!ensureUserWhatsAppPaired(ownerUserId, res)) {
        return;
      }

      let recipients: ContactRecord[];
      if (body.tag) {
        recipients = await listContacts(ownerUserId, undefined, body.tag);
      } else {
        const all = await listContacts(ownerUserId);
        if (body.contactIds && body.contactIds.length > 0) {
          const wanted = new Set(body.contactIds);
          recipients = all.filter((c) => wanted.has(c.id));
        } else {
          recipients = all;
        }
      }

      if (recipients.length === 0) {
        res.status(400).json({
          success: false,
          message: 'Tidak ada contact yang cocok dengan target broadcast.',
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

      res.json({
        success: true,
        message:
          queueDelayMs > 0
            ? `Broadcast ke ${recipients.length} contact dijadwalkan pada ${new Date(scheduledMs!).toISOString()}.`
            : `Broadcast ke ${recipients.length} contact berhasil dimasukkan ke antrean.`,
        data: {
          userId: ownerUserId,
          totalRecipients: recipients.length,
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
