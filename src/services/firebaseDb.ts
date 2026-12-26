import fs from 'node:fs';
import path from 'node:path';
import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getDatabase, type Database } from 'firebase-admin/database';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type StoredMessageDirection = 'outbound' | 'inbound';
export type StoredMessageSource = 'api' | 'device';
export type StoredMessageChatType = 'personal' | 'group' | 'channel' | 'status' | 'broadcast' | 'bot';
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
  chatName?: string | null;
  senderPhone?: string | null;
  pushName?: string | null;
  isGroup?: boolean;
  chatType?: StoredMessageChatType;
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
const MESSAGES_BY_USER_PATH = 'whatsapp/messagesByUser';
const WA_ID_INDEX_PATH = 'whatsapp/waIdIndex';

const MESSAGE_USER_CACHE_MAX = 5000;
const messageUserIdCache = new Map<string, string>();

interface HistoryCacheEntry {
  expiresAt: number;
  data: StoredMessageRecord[];
}

const HISTORY_CACHE_MAX = 100;
const HISTORY_CACHE_TTL_RECENT_MS = 5_000;
const HISTORY_CACHE_TTL_PAST_MS = 30_000;
const historyCache = new Map<string, HistoryCacheEntry>();

function rememberMessageOwner(messageId: string | null | undefined, userId: string | null | undefined): void {
  if (!messageId || !userId) return;
  if (messageUserIdCache.size >= MESSAGE_USER_CACHE_MAX) {
    const oldestKey = messageUserIdCache.keys().next().value;
    if (oldestKey) messageUserIdCache.delete(oldestKey);
  }
  messageUserIdCache.set(messageId, userId);
}

async function resolveMessageOwner(database: Database, messageId: string): Promise<string | null> {
  const cached = messageUserIdCache.get(messageId);
  if (cached) return cached;
  try {
    const snap = await database.ref(`${MESSAGES_PATH}/${messageId}/userId`).get();
    const val = snap.val();
    if (typeof val === 'string' && val.trim()) {
      rememberMessageOwner(messageId, val);
      return val;
    }
  } catch {
    // ignore lookup errors; canonical path will still be updated
  }
  return null;
}

function invalidateHistoryCache(userId?: string | null): void {
  if (!userId) {
    historyCache.clear();
    return;
  }
  const userPrefix = `${userId}|`;
  for (const key of historyCache.keys()) {
    if (key.startsWith(userPrefix) || key.startsWith('all|')) {
      historyCache.delete(key);
    }
  }
}

function getCachedHistory(cacheKey: string): StoredMessageRecord[] | null {
  const entry = historyCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    historyCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

function setCachedHistory(cacheKey: string, data: StoredMessageRecord[], ttlMs: number): void {
  if (historyCache.size >= HISTORY_CACHE_MAX) {
    const oldestKey = historyCache.keys().next().value;
    if (oldestKey) historyCache.delete(oldestKey);
  }
  historyCache.set(cacheKey, {
    expiresAt: Date.now() + ttlMs,
    data,
  });
}

function userMessagesPath(userId: string): string {
  return `${MESSAGES_BY_USER_PATH}/${sanitizeRtdbKey(userId)}`;
}

let db: Database | null = null;
let initialized = false;

function sanitizeRtdbKey(key: string): string {
  return key.replace(/[.#$\[\]\/]/g, '_');
}

function extractPhone(remoteJid: string): string {
  return remoteJid.split('@')[0]?.split(':')[0] || remoteJid;
}

function resolveChatType(
  remoteJid: string,
  isGroup?: boolean,
  explicit?: StoredMessageChatType
): StoredMessageChatType {
  if (explicit) return explicit;
  if (remoteJid === 'status@broadcast') return 'status';
  if (remoteJid.endsWith('@broadcast')) return 'broadcast';
  if (remoteJid.endsWith('@newsletter')) return 'channel';
  if (remoteJid.endsWith('@bot')) return 'bot';
  if (isGroup || remoteJid.endsWith('@g.us')) return 'group';
  return 'personal';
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
  phone?: string | null;
  chatType?: StoredMessageChatType;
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
    const messageId = ref.key;
    const chatType = resolveChatType(input.remoteJid, undefined, input.chatType);
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: null,
      jobId: input.jobId ?? null,
      direction: 'outbound',
      source: 'api',
      phone: input.phone?.trim() || extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      isGroup: chatType === 'group',
      chatType,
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

    if (messageId && input.userId) {
      const updates: Record<string, unknown> = {
        [`${MESSAGES_PATH}/${messageId}`]: record,
        [`${userMessagesPath(input.userId)}/${messageId}`]: record,
      };
      await database.ref().update(updates);
      rememberMessageOwner(messageId, input.userId);
    } else {
      await ref.set(record);
    }

    invalidateHistoryCache(input.userId);
    return messageId;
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
    const now = Date.now();
    const ownerId = await resolveMessageOwner(database, messageId);
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/jobId`]: String(jobId),
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
    };
    if (ownerId) {
      const uPath = `${userMessagesPath(ownerId)}/${messageId}`;
      updates[`${uPath}/jobId`] = String(jobId);
      updates[`${uPath}/updatedAt`] = now;
    }
    await database.ref().update(updates);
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
    const now = Date.now();
    const ownerId = await resolveMessageOwner(database, messageId);
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/status`]: 'processing',
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
    };
    if (jobId) {
      updates[`${MESSAGES_PATH}/${messageId}/jobId`] = String(jobId);
    }
    if (ownerId) {
      const uPath = `${userMessagesPath(ownerId)}/${messageId}`;
      updates[`${uPath}/status`] = 'processing';
      updates[`${uPath}/updatedAt`] = now;
      if (jobId) updates[`${uPath}/jobId`] = String(jobId);
    }
    await database.ref().update(updates);
    invalidateHistoryCache(ownerId);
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
    const ownerId = await resolveMessageOwner(database, messageId);
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/status`]: 'sent',
      [`${MESSAGES_PATH}/${messageId}/sentAt`]: now,
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
      [`${MESSAGES_PATH}/${messageId}/errorMessage`]: null,
    };

    if (ownerId) {
      const uPath = `${userMessagesPath(ownerId)}/${messageId}`;
      updates[`${uPath}/status`] = 'sent';
      updates[`${uPath}/sentAt`] = now;
      updates[`${uPath}/updatedAt`] = now;
      updates[`${uPath}/errorMessage`] = null;
    }

    if (waMessageId) {
      updates[`${MESSAGES_PATH}/${messageId}/waMessageId`] = waMessageId;
      if (ownerId) {
        updates[`${userMessagesPath(ownerId)}/${messageId}/waMessageId`] = waMessageId;
      }
      updates[`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(waMessageId)}`] = messageId;
    }

    await database.ref().update(updates);
    invalidateHistoryCache(ownerId);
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
    const now = Date.now();
    const ownerId = await resolveMessageOwner(database, messageId);
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/status`]: 'failed',
      [`${MESSAGES_PATH}/${messageId}/errorMessage`]: errorMessage,
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
    };
    if (ownerId) {
      const uPath = `${userMessagesPath(ownerId)}/${messageId}`;
      updates[`${uPath}/status`] = 'failed';
      updates[`${uPath}/errorMessage`] = errorMessage;
      updates[`${uPath}/updatedAt`] = now;
    }
    await database.ref().update(updates);
    invalidateHistoryCache(ownerId);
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

    const now = Date.now();
    const ownerId = await resolveMessageOwner(database, messageId);
    const updates: Record<string, unknown> = {
      [`${MESSAGES_PATH}/${messageId}/status`]: mappedStatus,
      [`${MESSAGES_PATH}/${messageId}/updatedAt`]: now,
    };
    if (ownerId) {
      const uPath = `${userMessagesPath(ownerId)}/${messageId}`;
      updates[`${uPath}/status`] = mappedStatus;
      updates[`${uPath}/updatedAt`] = now;
    }

    await database.ref().update(updates);
    invalidateHistoryCache(ownerId);
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error, waMessageId }, 'Firebase updateMessageAckStatus failed');
  }
}

export async function saveDeviceOutboundMessage(input: {
  userId?: string | null;
  waMessageId?: string | null;
  remoteJid: string;
  phone?: string | null;
  chatName?: string | null;
  senderPhone?: string | null;
  pushName?: string | null;
  isGroup?: boolean;
  chatType?: StoredMessageChatType;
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
    const messageId = ref.key;
    const chatType = resolveChatType(input.remoteJid, input.isGroup, input.chatType);
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: input.waMessageId ?? null,
      jobId: null,
      direction: 'outbound',
      source: 'device',
      phone: input.phone?.trim() || extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      chatName: input.chatName ?? null,
      senderPhone: input.senderPhone ?? null,
      pushName: input.pushName ?? null,
      isGroup: chatType === 'group',
      chatType,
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

    if (messageId) {
      const updates: Record<string, unknown> = {
        [`${MESSAGES_PATH}/${messageId}`]: record,
      };
      if (input.userId) {
        updates[`${userMessagesPath(input.userId)}/${messageId}`] = record;
        rememberMessageOwner(messageId, input.userId);
      }
      if (input.waMessageId) {
        updates[`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(input.waMessageId)}`] = messageId;
      }
      await database.ref().update(updates);
    } else {
      await ref.set(record);
    }

    invalidateHistoryCache(input.userId);
    return messageId;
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
  phone?: string | null;
  chatName?: string | null;
  senderPhone?: string | null;
  pushName?: string | null;
  isGroup?: boolean;
  chatType?: StoredMessageChatType;
  type: string;
  content?: string | null;
  filename?: string | null;
}): Promise<string | null> {
  const database = getDb();
  if (!database) return null;

  try {
    const now = Date.now();
    const ref = database.ref(MESSAGES_PATH).push();
    const messageId = ref.key;
    const chatType = resolveChatType(input.remoteJid, input.isGroup, input.chatType);
    const record: Omit<StoredMessageRecord, 'id'> = {
      userId: input.userId ?? null,
      waMessageId: input.waMessageId ?? null,
      jobId: null,
      direction: 'inbound',
      phone: input.phone?.trim() || extractPhone(input.remoteJid),
      remoteJid: input.remoteJid,
      chatName: input.chatName ?? null,
      senderPhone: input.senderPhone ?? null,
      pushName: input.pushName ?? null,
      isGroup: chatType === 'group',
      chatType,
      type: input.type,
      content: input.content ?? null,
      mediaUrl: null,
      filename: input.filename ?? null,
      status: 'received',
      errorMessage: null,
      createdAt: now,
      sentAt: now,
      updatedAt: now,
    };

    if (messageId) {
      const updates: Record<string, unknown> = {
        [`${MESSAGES_PATH}/${messageId}`]: record,
      };
      if (input.userId) {
        updates[`${userMessagesPath(input.userId)}/${messageId}`] = record;
        rememberMessageOwner(messageId, input.userId);
      }
      if (input.waMessageId) {
        updates[`${WA_ID_INDEX_PATH}/${sanitizeRtdbKey(input.waMessageId)}`] = messageId;
      }
      await database.ref().update(updates);
    } else {
      await ref.set(record);
    }

    invalidateHistoryCache(input.userId);
    return messageId;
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

  const cacheKey = `${userId || 'all'}|${phone || ''}|${safeLimit}|${hasStartAt ? dateRange!.startAt! : ''}|${hasEndAt ? dateRange!.endAt! : ''}`;
  const cached = getCachedHistory(cacheKey);
  if (cached) {
    return cached;
  }

  const runQuery = async (
    basePath: string,
    fetchLimit: number,
    filterUserId?: string
  ): Promise<StoredMessageRecord[]> => {
    let query = database.ref(basePath).orderByChild('createdAt');
    if (hasDateRange) {
      if (hasStartAt) query = query.startAt(dateRange!.startAt!);
      if (hasEndAt) query = query.endAt(dateRange!.endAt!);
    }
    query = query.limitToLast(fetchLimit);

    const snapshot = await query.get();
    const rows: StoredMessageRecord[] = [];
    snapshot.forEach((child) => {
      const val = child.val() as Omit<StoredMessageRecord, 'id'> | null;
      if (!val) return;
      if (filterUserId && val.userId !== filterUserId) return;
      if (phone && val.phone !== phone) return;
      rows.push({ id: child.key || undefined, ...val });
    });
    return rows;
  };

  let items: StoredMessageRecord[] = [];

  if (userId) {
    // Prioritaskan path per-user agar hanya membaca data milik user terkait (hemat bandwidth RTDB)
    const userFetchLimit = phone ? Math.min(safeLimit * 4, 1000) : safeLimit;
    items = await runQuery(userMessagesPath(userId), userFetchLimit);

    // Fallback ke path global untuk data historis sebelum indeks per-user aktif
    if (items.length === 0) {
      const fallbackLimit = Math.min(safeLimit * 4, 2000);
      items = await runQuery(MESSAGES_PATH, fallbackLimit, userId);
    }
  } else {
    const globalFetchLimit = phone ? Math.min(safeLimit * 4, 1000) : safeLimit;
    items = await runQuery(MESSAGES_PATH, globalFetchLimit);
  }

  items.sort((a, b) => b.createdAt - a.createdAt);
  const result = items.slice(0, safeLimit);

  const isPastRange = hasEndAt && dateRange!.endAt! < Date.now() - 60_000;
  setCachedHistory(
    cacheKey,
    result,
    isPastRange ? HISTORY_CACHE_TTL_PAST_MS : HISTORY_CACHE_TTL_RECENT_MS
  );

  return result;
}
