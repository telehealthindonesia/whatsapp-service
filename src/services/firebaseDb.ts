import fs from 'node:fs';
import path from 'node:path';
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getDatabase, type Database } from 'firebase-admin/database';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type StoredMessageDirection = 'outbound' | 'inbound';
export type StoredMessageSource = 'api' | 'device';
export type StoredMessageStatus =
  | 'queued'
  | 'processing'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'played'
  | 'failed'
  | 'received';

export interface StoredMessageRecord {
  id?: string;
  userId?: string | null;
  waMessageId: string | null;
  jobId: string | null;
  direction: StoredMessageDirection;
  source?: StoredMessageSource | null;
  phone: string;
  remoteJid: string;
  pushName?: string | null;
  isGroup?: boolean;
  type: string;
  content: string | null;
  mediaUrl: string | null;
  filename?: string | null;
  status: StoredMessageStatus;
  errorMessage: string | null;
  createdAt: number;
  sentAt: number | null;
  updatedAt: number;
}

const MESSAGES_PATH = 'whatsapp/messages';
const WA_ID_INDEX_PATH = 'whatsapp/waIdIndex';

let db: Database | null = null;
let initialized = false;

function sanitizeRtdbKey(key: string): string {
  return key.replace(/[.#$\[\]\/]/g, '_');
}

function extractPhone(remoteJid: string): string {
  return remoteJid.split('@')[0]?.split(':')[0] || remoteJid;
}

function loadServiceAccount(): ServiceAccount | null {
  const { serviceAccountPath, projectId, clientEmail, privateKey } = config.firebase;

  if (serviceAccountPath) {
    const resolved = path.resolve(serviceAccountPath);
    if (!fs.existsSync(resolved)) {
      logger.warn({ path: resolved }, 'Firebase service account file not found.');
      return null;
    }
    const raw = fs.readFileSync(resolved, 'utf8');
    return JSON.parse(raw) as ServiceAccount;
  }

  if (projectId && clientEmail && privateKey) {
    return {
      projectId,
      clientEmail,
      privateKey,
    };
  }

  return null;
}

function getDb(): Database | null {
  if (initialized) {
    return db;
  }
  initialized = true;

  const databaseURL = config.firebase.databaseUrl;
  if (!databaseURL) {
    logger.info('Firebase Realtime Database not configured (FIREBASE_DATABASE_URL empty). Skipping DB logging.');
    return null;
  }

  try {
    const serviceAccount = loadServiceAccount();
    if (!serviceAccount) {
      logger.warn('Firebase credentials not configured. Set FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY or FIREBASE_SERVICE_ACCOUNT_PATH.');
      return null;
    }

    const app =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            credential: cert(serviceAccount),
            databaseURL,
          });

    db = getDatabase(app);
    logger.info({ databaseURL }, 'Firebase Realtime Database connected successfully');
    return db;
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : error },
      'Failed to initialize Firebase Realtime Database'
    );
    return null;
  }
}

export function getFirebaseDatabase(): Database | null {
  return getDb();
}

export function isFirebaseEnabled(): boolean {
  return getDb() !== null;
}

export async function createOutboundMessage(input: {
  userId?: string | null;
  remoteJid: string;
  type: string;
  content?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  status?: StoredMessageStatus;
  jobId?: string | null;
}): Promise<string | null> {
  const database = getDb();
  if (!database) return null;

  try {
    const now = Date.now();
    const ref = database.ref(MESSAGES_PATH).push();
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: null,
      jobId: input.jobId ?? null,
      direction: 'outbound',
      source: 'api',
      phone: extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      isGroup: input.remoteJid.endsWith('@g.us'),
      type: input.type,
      content: input.content ?? null,
      mediaUrl: input.mediaUrl ?? null,
      filename: input.filename ?? null,
      status: input.status ?? 'queued',
      errorMessage: null,
      createdAt: now,
      sentAt: null,
      updatedAt: now,
    };
    await ref.set(record);
    return ref.key;
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error }, 'Firebase createOutboundMessage failed');
    return null;
  }
}

export async function attachJobId(messageId: string | null | undefined, jobId: string | undefined): Promise<void> {
  if (!messageId || !jobId) return;
  const database = getDb();
  if (!database) return;

  try {
    await database.ref(`${MESSAGES_PATH}/${messageId}`).update({
      jobId: String(jobId),
      updatedAt: Date.now(),
    });
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, messageId }, 'Firebase attachJobId failed');
  }
}

export async function markMessageProcessing(
  messageId: string | null | undefined,
  jobId?: string
): Promise<void> {
  if (!messageId) return;
  const database = getDb();
  if (!database) return;

  try {
    await database.ref(`${MESSAGES_PATH}/${messageId}`).update({
      status: 'processing',
      ...(jobId ? { jobId: String(jobId) } : {}),
      updatedAt: Date.now(),
    });
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, messageId }, 'Firebase markMessageProcessing failed');
  }
}

export async function markMessageSent(
  messageId: string | null | undefined,
  waMessageId?: string | null
): Promise<void> {
  if (!messageId) return;
  const database = getDb();
  if (!database) return;

  try {
    const now = Date.now();
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/status`]: 'sent',
      [`${MESSAGES_PATH}/${messageId}/sentAt`]: now,
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
      [`${MESSAGES_PATH}/${messageId}/errorMessage`]: null,
    };

    if (waMessageId) {
      updates[`${MESSAGES_PATH}/${messageId}/waMessageId`] = waMessageId;
      updates[`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(waMessageId)}`] = messageId;
    }

    await database.ref().update(updates);
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, messageId }, 'Firebase markMessageSent failed');
  }
}

export async function markMessageFailed(
  messageId: string | null | undefined,
  errorMessage: string
): Promise<void> {
  if (!messageId) return;
  const database = getDb();
  if (!database) return;

  try {
    await database.ref(`${MESSAGES_PATH}/${messageId}`).update({
      status: 'failed',
      errorMessage,
      updatedAt: Date.now(),
    });
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, messageId }, 'Firebase markMessageFailed failed');
  }
}

function mapBaileysAckToStatus(ackStatus: number): StoredMessageStatus | null {
  switch (ackStatus) {
    case 2:
      return 'sent';
    case 3:
      return 'delivered';
    case 4:
      return 'read';
    case 5:
      return 'played';
    default:
      return null;
  }
}

export async function updateMessageAckStatus(
  waMessageId: string | null | undefined,
  ackStatus: number | null | undefined
): Promise<void> {
  if (!waMessageId || typeof ackStatus !== 'number') return;
  const mappedStatus = mapBaileysAckToStatus(ackStatus);
  if (!mappedStatus) return;

  const database = getDb();
  if (!database) return;

  try {
    const indexSnap = await database.ref(`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(waMessageId)}`).get();
    const messageId = indexSnap.val() as string | null;
    if (!messageId) return;

    await database.ref(`${MESSAGES_PATH}/${messageId}`).update({
      status: mappedStatus,
      updatedAt: Date.now(),
    });
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, waMessageId }, 'Firebase updateMessageAckStatus failed');
  }
}

export async function saveDeviceOutboundMessage(input: {
  userId?: string | null;
  waMessageId?: string | null;
  remoteJid: string;
  pushName?: string | null;
  isGroup?: boolean;
  type: string;
  content?: string | null;
  filename?: string | null;
  timestampMs?: number | null;
}): Promise<string | null> {
  const database = getDb();
  if (!database) return null;

  try {
    // Hindari duplikasi jika pesan sudah tercatat dari API (via waIdIndex)
    if (input.waMessageId) {
      const existingSnap = await database
        .ref(`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(input.waMessageId)}`)
        .get();
      if (existingSnap.exists()) {
        return null;
      }
    }

    const now = Date.now();
    const msgTime =
      typeof input.timestampMs === 'number' && Number.isFinite(input.timestampMs) && input.timestampMs > 0
        ? input.timestampMs
        : now;

    const ref = database.ref(MESSAGES_PATH).push();
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: input.waMessageId ?? null,
      jobId: null,
      direction: 'outbound',
      source: 'device',
      phone: extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      pushName: input.pushName ?? null,
      isGroup: Boolean(input.isGroup),
      type: input.type,
      content: input.content ?? null,
      mediaUrl: null,
      filename: input.filename ?? null,
      status: 'sent',
      errorMessage: null,
      createdAt: msgTime,
      sentAt: msgTime,
      updatedAt: now,
    };

    await ref.set(record);

    if (input.waMessageId && ref.key) {
      await database.ref(`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(input.waMessageId)}`).set(ref.key);
    }

    return ref.key;
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : error },
      'Firebase saveDeviceOutboundMessage failed'
    );
    return null;
  }
}

export async function saveInboundMessage(input: {
  userId?: string | null;
  waMessageId?: string | null;
  remoteJid: string;
  pushName?: string | null;
  isGroup?: boolean;
  type: string;
  content?: string | null;
}): Promise<string | null> {
  const database = getDb();
  if (!database) return null;

  try {
    const now = Date.now();
    const ref = database.ref(MESSAGES_PATH).push();
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: input.waMessageId ?? null,
      jobId: null,
      direction: 'inbound',
      phone: extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      pushName: input.pushName ?? null,
      isGroup: Boolean(input.isGroup),
      type: input.type,
      content: input.content ?? null,
      mediaUrl: null,
      status: 'received',
      errorMessage: null,
      createdAt: now,
      sentAt: now,
      updatedAt: now,
    };

    await ref.set(record);

    if (input.waMessageId && ref.key) {
      await database.ref(`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(input.waMessageId)}`).set(ref.key);
    }

    return ref.key;
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error }, 'Firebase saveInboundMessage failed');
    return null;
  }
}

export interface MessageHistoryDateRange {
  startAt?: number;
  endAt?: number;
}

export async function getRecentMessages(
  limit = 50,
  phone?: string,
  userId?: string,
  dateRange?: MessageHistoryDateRange
): Promise<StoredMessageRecord[]> {
  const database = getDb();
  if (!database) return [];

  const safeLimit = Math.min(Math.max(limit, 1), 1000);
  const hasStartAt = typeof dateRange?.startAt === 'number' && Number.isFinite(dateRange.startAt);
  const hasEndAt = typeof dateRange?.endAt === 'number' && Number.isFinite(dateRange.endAt);
  const hasDateRange = hasStartAt || hasEndAt;

  let snapshot;
  if (hasDateRange) {
    let query = database.ref(MESSAGES_PATH).orderByChild('createdAt');
    if (hasStartAt) {
      query = query.startAt(dateRange!.startAt!);
    }
    if (hasEndAt) {
      query = query.endAt(dateRange!.endAt!);
    }
    snapshot = await query.get();
  } else {
    const fetchLimit = phone || userId ? Math.min(safeLimit * 4, 500) : safeLimit;
    snapshot = await database
      .ref(MESSAGES_PATH)
      .orderByChild('createdAt')
      .limitToLast(fetchLimit)
      .get();
  }

  const items: StoredMessageRecord[] = [];
  snapshot.forEach((child) => {
    const val = child.val() as Omit<StoredMessageRecord, 'id'> | null;
    if (!val) return;
    if (userId && val.userId !== userId) return;
    if (phone && val.phone !== phone) return;
    items.push({ id: child.key || undefined, ...val });
  });

  items.sort((a, b) => b.createdAt - a.createdAt);
  return items.slice(0, safeLimit);
}
