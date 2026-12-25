import axios from 'axios';
import crypto from 'crypto';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { getActiveWebhookTargets } from './apiKeyService.js';

export interface WebhookPayload {
  event: 'message.received' | 'message.status' | 'connection.status';
  timestamp: number;
  data: any;
}

interface WebhookDestination {
  url: string;
  apiKeyId?: string;
  apiKeyName?: string;
}

async function dispatchToDestination(
  destination: WebhookDestination,
  rawData: string,
  event: WebhookPayload['event']
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'TSI-WhatsApp-Service/1.0',
  };

  if (destination.apiKeyId) {
    headers['X-API-Key-Id'] = destination.apiKeyId;
  }

  if (config.webhook.secret) {
    const signature = crypto
      .createHmac('sha256', config.webhook.secret)
      .update(rawData)
      .digest('hex');
    headers['X-Hub-Signature-256'] = signature;
  }

  try {
    await axios.post(destination.url, rawData, {
      headers,
      timeout: 5000,
    });

    logger.debug(
      { event, url: destination.url, apiKeyId: destination.apiKeyId },
      'Webhook sent successfully'
    );
  } catch (error: any) {
    logger.warn(
      { error: error.message, url: destination.url, apiKeyId: destination.apiKeyId },
      'Failed to send webhook notification'
    );
  }
}

export async function sendWebhook(payload: WebhookPayload): Promise<void> {
  const destinations: WebhookDestination[] = [];
  const seenUrls = new Set<string>();

  const dynamicTargets = await getActiveWebhookTargets();
  for (const target of dynamicTargets) {
    const normalizedUrl = target.callbackUrl.trim();
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;
    seenUrls.add(normalizedUrl);
    destinations.push({
      url: normalizedUrl,
      apiKeyId: target.apiKeyId,
      apiKeyName: target.name,
    });
  }

  const globalUrl = config.webhook.url.trim();
  if (globalUrl && !seenUrls.has(globalUrl)) {
    seenUrls.add(globalUrl);
    destinations.push({ url: globalUrl });
  }

  if (destinations.length === 0) {
    return;
  }

  const rawData = JSON.stringify(payload);
  await Promise.allSettled(
    destinations.map((destination) => dispatchToDestination(destination, rawData, payload.event))
  );
}
