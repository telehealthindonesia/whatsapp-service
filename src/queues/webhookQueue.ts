import axios from 'axios';
import crypto from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { redisConnection } from './redis.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { resolveSafeExternalUrl } from '../utils/urlSecurity.js';

export interface WebhookJobData {
  url: string;
  rawData: string;
  event: string;
  apiKeyId?: string;
  secret?: string | null;
}

export async function deliverWebhookHttp(jobData: WebhookJobData): Promise<void> {
  // Proteksi SSRF + DNS pinning untuk callback_url milik API Key dinamis (user-supplied)
  let httpAgent: unknown;
  let httpsAgent: unknown;
  if (jobData.apiKeyId) {
    const resolved = await resolveSafeExternalUrl(jobData.url);
    httpAgent = resolved.httpAgent;
    httpsAgent = resolved.httpsAgent;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'TSI-WhatsApp-Service/1.0',
  };

  if (jobData.apiKeyId) {
    headers['X-API-Key-Id'] = jobData.apiKeyId;
  }

  if (jobData.secret) {
    const signature = crypto
      .createHmac('sha256', jobData.secret)
      .update(jobData.rawData)
      .digest('hex');
    headers['X-Hub-Signature-256'] = signature;
  }

  await axios.post(jobData.url, jobData.rawData, {
    headers,
    timeout: 8000,
    maxRedirects: 0,
    ...(httpAgent ? { httpAgent, httpsAgent } : {}),
  });
}

export const webhookQueue = new Queue<WebhookJobData>('whatsapp-webhooks', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 3000,
    },
    removeOnComplete: {
      count: 500,
    },
    removeOnFail: {
      count: 500,
    },
  },
});

export const webhookWorker = new Worker<WebhookJobData>(
  'whatsapp-webhooks',
  async (job: Job<WebhookJobData>) => {
    await deliverWebhookHttp(job.data);
    logger.debug(
      { jobId: job.id, event: job.data.event, url: job.data.url, apiKeyId: job.data.apiKeyId },
      'Webhook delivered successfully'
    );
  },
  {
    connection: redisConnection,
    concurrency: config.queues.webhookWorkerConcurrency,
  }
);

webhookWorker.on('failed', (job, err) => {
  logger.warn(
    {
      jobId: job?.id,
      attempt: job?.attemptsMade,
      maxAttempts: job?.opts?.attempts,
      url: job?.data?.url,
      apiKeyId: job?.data?.apiKeyId,
      error: err.message,
    },
    'Webhook delivery attempt failed'
  );
});
