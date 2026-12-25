import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { formatToWhatsAppJid } from '../utils/phone.js';
import { messageQueue } from '../queues/messageQueue.js';
import { whatsAppCore } from '../core/baileys.js';
import {
  attachJobId,
  createOutboundMessage,
  getRecentMessages,
  isFirebaseEnabled,
  markMessageFailed,
  markMessageSent,
} from '../services/firebaseDb.js';

export class MessageController {
  public static async sendText(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        message: z.string().min(1, 'Message text cannot be empty'),
        delayMs: z.number().optional(),
        immediate: z.boolean().optional(),
      });

      const body = schema.parse(req.body);
      const jid = formatToWhatsAppJid(body.to);

      if (body.immediate) {
        if (!whatsAppCore.isReady()) {
          res.status(503).json({ success: false, message: 'WhatsApp client is not ready' });
          return;
        }
        const dbMessageId = await createOutboundMessage({
          remoteJid: jid,
          type: 'text',
          content: body.message,
          status: 'processing',
        });
        try {
          const sent = await whatsAppCore.sendRawMessage(jid, { text: body.message }, { delayMs: body.delayMs });
          await markMessageSent(dbMessageId, sent?.key?.id ?? null);
          res.json({ success: true, message: 'Message sent immediately', data: sent, dbMessageId });
        } catch (err: any) {
          await markMessageFailed(dbMessageId, err?.message || 'Failed to send message');
          throw err;
        }
        return;
      }

      const dbMessageId = await createOutboundMessage({
        remoteJid: jid,
        type: 'text',
        content: body.message,
        status: 'queued',
      });

      const job = await messageQueue.add('send-text', {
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
          to: jid,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async sendMedia(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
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
      const jid = formatToWhatsAppJid(body.to);
      const uploadedFile = req.file;

      if (!body.mediaUrl && !uploadedFile) {
        res.status(400).json({
          success: false,
          message: 'Either mediaUrl or an uploaded file is required',
        });
        return;
      }

      const filename = body.filename || uploadedFile?.originalname;
      const dbMessageId = await createOutboundMessage({
        remoteJid: jid,
        type: body.type,
        content: body.caption || null,
        mediaUrl: body.mediaUrl || null,
        filename: filename || null,
        status: 'queued',
      });

      const job = await messageQueue.add('send-media', {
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
      const schema = z.object({
        to: z.string().min(5, 'Recipient phone number or JID is required'),
        latitude: z.number(),
        longitude: z.number(),
        name: z.string().optional(),
        address: z.string().optional(),
        delayMs: z.number().optional(),
      });

      const body = schema.parse(req.body);
      const jid = formatToWhatsAppJid(body.to);

      const dbMessageId = await createOutboundMessage({
        remoteJid: jid,
        type: 'location',
        content: body.name || body.address || `${body.latitude},${body.longitude}`,
        status: 'queued',
      });

      const job = await messageQueue.add('send-location', {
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
          to: jid,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getQueueStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const counts = await messageQueue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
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
      const limit = parseInt(String(req.query.limit || '50'), 10);
      const phone = typeof req.query.phone === 'string' && req.query.phone.trim()
        ? req.query.phone.trim().replace(/\D/g, '')
        : undefined;

      const messages = await getRecentMessages(Number.isNaN(limit) ? 50 : limit, phone);
      res.json({
        success: true,
        firebaseEnabled: isFirebaseEnabled(),
        data: messages,
      });
    } catch (error) {
      next(error);
    }
  }
}
