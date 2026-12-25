import { Queue, Worker, Job } from 'bullmq';
import { redisConnection } from './redis.js';
import { whatsAppCore } from '../core/baileys.js';
import { logger } from '../utils/logger.js';
import {
  markMessageFailed,
  markMessageProcessing,
  markMessageSent,
} from '../services/firebaseDb.js';
import axios from 'axios';
import fs from 'fs';

export type MessageJobType = 'text' | 'image' | 'document' | 'video' | 'audio' | 'location';

export interface MessageJobData {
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
      count: 500, // Simpan 500 riwayat pesan sukses terakhir
    },
    removeOnFail: {
      count: 500, // Simpan 500 riwayat pesan gagal terakhir
    },
  },
});

export const messageWorker = new Worker<MessageJobData>(
  'whatsapp-messages',
  async (job: Job<MessageJobData>) => {
    logger.info({ jobId: job.id, type: job.data.type, to: job.data.to }, 'Processing queued WhatsApp message');

    if (!whatsAppCore.isReady()) {
      throw new Error('WhatsApp client is not ready. Message will be retried.');
    }

    await markMessageProcessing(job.data.dbMessageId, job.id);

    const { type, to, delayMs } = job.data;
    let sentResult: any;

    switch (type) {
      case 'text': {
        if (!job.data.text) throw new Error('Text message content is required');
        sentResult = await whatsAppCore.sendRawMessage(to, { text: job.data.text }, { delayMs });
        break;
      }

      case 'image': {
        let mediaBuffer: Buffer;
        if (job.data.mediaUrl) {
          const res = await axios.get(job.data.mediaUrl, { responseType: 'arraybuffer' });
          mediaBuffer = Buffer.from(res.data);
        } else if (job.data.mediaPath && fs.existsSync(job.data.mediaPath)) {
          mediaBuffer = fs.readFileSync(job.data.mediaPath);
        } else {
          throw new Error('No valid image media URL or path provided');
        }

        sentResult = await whatsAppCore.sendRawMessage(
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
          const res = await axios.get(job.data.mediaUrl, { responseType: 'arraybuffer' });
          mediaBuffer = Buffer.from(res.data);
        } else if (job.data.mediaPath && fs.existsSync(job.data.mediaPath)) {
          mediaBuffer = fs.readFileSync(job.data.mediaPath);
        } else {
          throw new Error('No valid document media URL or path provided');
        }

        sentResult = await whatsAppCore.sendRawMessage(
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
  },
  {
    connection: redisConnection,
    concurrency: 1, // Memproses 1 per 1 agar teratur dan aman dari banned
    autorun: false, // Tunggu WhatsApp terhubung sebelum memproses antrean
  }
);

let workerStarted = false;

function syncWorkerWithWhatsApp(status: string): void {
  if (status === 'connected') {
    if (!workerStarted) {
      workerStarted = true;
      logger.info('WhatsApp connected. Starting message queue worker...');
      void messageWorker.run().catch((err) => {
        logger.error({ error: err?.message || err }, 'Message worker run error');
      });
    } else if (messageWorker.isPaused()) {
      logger.info('WhatsApp reconnected. Resuming message queue worker...');
      messageWorker.resume();
    }
  } else if (workerStarted && !messageWorker.isPaused()) {
    logger.warn({ status }, 'WhatsApp not connected. Pausing message queue worker so messages stay queued...');
    void messageWorker.pause();
  }
}

whatsAppCore.onConnectionChange(syncWorkerWithWhatsApp);
if (whatsAppCore.isReady()) {
  syncWorkerWithWhatsApp('connected');
}

messageWorker.on('completed', (job) => {
  logger.info({ jobId: job.id, to: job.data.to }, 'Message job completed successfully');
});

messageWorker.on('failed', (job, err) => {
  logger.error({ jobId: job?.id, error: err.message }, 'Message job failed');
  const maxAttempts = job?.opts?.attempts ?? 1;
  if (job && job.attemptsMade >= maxAttempts) {
    void markMessageFailed(job.data.dbMessageId, err.message);
  }
});
