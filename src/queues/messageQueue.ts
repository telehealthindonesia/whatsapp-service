import { Queue, Worker, Job } from 'bullmq';
import { redisConnection } from './redis.js';
import { config } from '../config/env.js';
import { whatsAppCore } from '../core/baileys.js';
import { logger } from '../utils/logger.js';
import {
  markMessageFailed,
  markMessageProcessing,
  markMessageSent,
} from '../services/firebaseDb.js';
import axios from 'axios';
import fs from 'fs';
import { resolveSafeExternalUrl } from '../utils/urlSecurity.js';

const MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB

async function fetchSafeRemoteMedia(url: string): Promise<Buffer> {
  const { httpAgent, httpsAgent } = await resolveSafeExternalUrl(url);
  const res = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 15000,
    maxRedirects: 0,
    maxContentLength: MAX_REMOTE_MEDIA_BYTES,
    maxBodyLength: MAX_REMOTE_MEDIA_BYTES,
    httpAgent,
    httpsAgent,
  });
  return Buffer.from(res.data);
}

function cleanupUploadedFile(mediaPath?: string): void {
  if (!mediaPath) return;
  try {
    if (fs.existsSync(mediaPath)) {
      fs.unlinkSync(mediaPath);
    }
  } catch (err) {
    logger.debug({ err, mediaPath }, 'Failed to clean up temporary uploaded file');
  }
}

export type MessageJobType = 'text' | 'image' | 'document' | 'video' | 'audio' | 'location';

export interface MessageJobData {
  userId: string;
  sessionKey?: string;
  dbMessageId?: string | null;
  type: MessageJobType;
  to: string; // JID or normalized phone number
  text?: string;
  mediaUrl?: string;
  mediaPath?: string;
  caption?: string;
  filename?: string;
  mimetype?: string;
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  delayMs?: number;
}

export const messageQueue = new Queue<MessageJobData>('whatsapp-messages', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
    removeOnComplete: {
      count: 500,
    },
    removeOnFail: {
      count: 500,
    },
  },
});

const userSendLocks = new Map<string, Promise<void>>();

async function withUserSendLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const previous = userSendLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  userSendLocks.set(userId, tail);

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (userSendLocks.get(userId) === tail) {
      userSendLocks.delete(userId);
    }
  }
}

const workerConcurrency = config.queues.messageWorkerConcurrency;

export const messageWorker = new Worker<MessageJobData>(
  'whatsapp-messages',
  async (job: Job<MessageJobData>) => {
    const ownerUserId = job.data.userId;
    if (!ownerUserId) {
      throw new Error('Job missing owner userId; cannot send WhatsApp message.');
    }
    const targetSessionKey = job.data.sessionKey || ownerUserId;

    return await withUserSendLock(targetSessionKey, async () => {
      logger.info(
        { jobId: job.id, userId: ownerUserId, sessionKey: targetSessionKey, type: job.data.type, to: job.data.to },
        'Processing queued WhatsApp message'
      );

      if (!whatsAppCore.isReady(targetSessionKey)) {
        throw new Error(
          `Sesi WhatsApp (${targetSessionKey}) milik user ${ownerUserId} belum terhubung. Pesan akan dicoba ulang.`
        );
      }

      await markMessageProcessing(job.data.dbMessageId, job.id);

      const { type, to, delayMs } = job.data;
      let sentResult: any;

      switch (type) {
        case 'text': {
          if (!job.data.text) throw new Error('Text message content is required');
          sentResult = await whatsAppCore.sendRawMessage(
            targetSessionKey,
            to,
            { text: job.data.text },
            { delayMs }
          );
          break;
        }

        case 'image': {
          let mediaBuffer: Buffer;
          if (job.data.mediaUrl) {
            mediaBuffer = await fetchSafeRemoteMedia(job.data.mediaUrl);
          } else if (job.data.mediaPath && fs.existsSync(job.data.mediaPath)) {
            mediaBuffer = fs.readFileSync(job.data.mediaPath);
          } else {
            throw new Error('No valid image media URL or path provided');
          }

          sentResult = await whatsAppCore.sendRawMessage(
            targetSessionKey,
            to,
            {
              image: mediaBuffer,
              caption: job.data.caption || '',
            },
            { delayMs }
          );
          break;
        }

        case 'document': {
          let mediaBuffer: Buffer;
          if (job.data.mediaUrl) {
            mediaBuffer = await fetchSafeRemoteMedia(job.data.mediaUrl);
          } else if (job.data.mediaPath && fs.existsSync(job.data.mediaPath)) {
            mediaBuffer = fs.readFileSync(job.data.mediaPath);
          } else {
            throw new Error('No valid document media URL or path provided');
          }

          sentResult = await whatsAppCore.sendRawMessage(
            targetSessionKey,
            to,
            {
              document: mediaBuffer,
              fileName: job.data.filename || 'document.pdf',
              mimetype: job.data.mimetype || 'application/pdf',
              caption: job.data.caption || '',
            },
            { delayMs }
          );
          break;
        }

        case 'location': {
          if (!job.data.location) throw new Error('Location coordinates are required');
          sentResult = await whatsAppCore.sendRawMessage(
            targetSessionKey,
            to,
            {
              location: {
                degreesLatitude: job.data.location.latitude,
                degreesLongitude: job.data.location.longitude,
                name: job.data.location.name,
                address: job.data.location.address,
              },
            },
            { delayMs }
          );
          break;
        }

        default:
          throw new Error(`Unsupported message job type: ${type}`);
      }

      await markMessageSent(job.data.dbMessageId, sentResult?.key?.id ?? null);
      return sentResult;
    });
  },
  {
    connection: redisConnection,
    concurrency: workerConcurrency,
    autorun: false,
  }
);

let workerStarted = false;

function syncWorkerWithWhatsApp(): void {
  const anyReady = whatsAppCore.hasAnyReadySession();
  if (anyReady) {
    if (!workerStarted) {
      workerStarted = true;
      logger.info('At least one WhatsApp session connected. Starting message queue worker...');
      void messageWorker.run().catch((err) => {
        logger.error({ error: err?.message || err }, 'Message worker run error');
      });
    } else if (messageWorker.isPaused()) {
      logger.info('WhatsApp session reconnected. Resuming message queue worker...');
      messageWorker.resume();
    }
  } else if (workerStarted && !messageWorker.isPaused()) {
    logger.warn('No active WhatsApp sessions connected. Pausing message queue worker...');
    void messageWorker.pause();
  }
}

whatsAppCore.onConnectionChange(() => {
  syncWorkerWithWhatsApp();
});
if (whatsAppCore.hasAnyReadySession()) {
  syncWorkerWithWhatsApp();
}

messageWorker.on('completed', (job) => {
  cleanupUploadedFile(job.data.mediaPath);
  logger.info({ jobId: job.id, userId: job.data.userId, to: job.data.to }, 'Message job completed successfully');
});

messageWorker.on('failed', (job, err) => {
  logger.error({ jobId: job?.id, userId: job?.data?.userId, error: err.message }, 'Message job failed');
  const maxAttempts = job?.opts?.attempts ?? 1;
  if (job && job.attemptsMade >= maxAttempts) {
    cleanupUploadedFile(job.data.mediaPath);
    void markMessageFailed(job.data.dbMessageId, err.message);
  }
});
