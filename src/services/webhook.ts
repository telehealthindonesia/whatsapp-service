import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { getActiveWebhookTargets } from './apiKeyService.js';
import { deliverWebhookHttp, webhookQueue, type WebhookJobData } from '../queues/webhookQueue.js';

export interface WebhookPayload {
  event: 'message.received' | 'message.status' | 'connection.status';
  timestamp: number;
  data: any;
}

interface WebhookDestination {
  url: string;
  apiKeyId?: string;
  secret: string | null;
}

export async function sendWebhook(payload: WebhookPayload, userId?: string): Promise<void> {
  const destinations: WebhookDestination[] = [];
  const seenKeys = new Set<string>();

  const dynamicTargets = await getActiveWebhookTargets(userId);
  for (const target of dynamicTargets) {
    const normalizedUrl = target.callbackUrl.trim();
    if (!normalizedUrl) continue;
    const secret = target.webhookSecret || config.webhook.secret || null;
    const dedupeKey = `${normalizedUrl}::${secret || ''}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    destinations.push({
      url: normalizedUrl,
      apiKeyId: target.apiKeyId,
      secret,
    });
  }

  const globalUrl = config.webhook.url.trim();
  if (globalUrl) {
    const globalSecret = config.webhook.secret || null;
    const dedupeKey = `${globalUrl}::${globalSecret || ''}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);
      destinations.push({
        url: globalUrl,
        secret: globalSecret,
      });
    }
  }

  if (destinations.length === 0) {
    return;
  }

  const rawData = JSON.stringify(payload);

  await Promise.allSettled(
    destinations.map(async (destination) => {
      const jobData: WebhookJobData = {
        url: destination.url,
        rawData,
        event: payload.event,
        apiKeyId: destination.apiKeyId,
        secret: destination.secret,
      };

      try {
        await webhookQueue.add(payload.event, jobData);
      } catch (err) {
        logger.warn(
          { error: err instanceof Error ? err.message : err, url: destination.url },
          'Failed to enqueue webhook in BullMQ; falling back to direct HTTP send'
        );
        try {
          await deliverWebhookHttp(jobData);
        } catch (httpErr: any) {
          logger.warn(
            { error: httpErr?.message, url: destination.url },
            'Direct webhook fallback delivery failed'
          );
        }
      }
    })
  );
}
