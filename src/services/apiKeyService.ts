import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { getUserById, UserServiceError, type UserRole, type UserStatus } from './userService.js';
import { logger } from '../utils/logger.js';

export const API_KEY_STATUSES = ['active', 'suspend', 'revoke', 'pending'] as const;
export type ApiKeyStatus = (typeof API_KEY_STATUSES)[number];

export interface StoredApiKeyRecord {
  id: string;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  name: string;
  callback_url: string | null;
  webhook_secret: string | null;
  valid_to: string; // ISO-8601 timestamp
  status: ApiKeyStatus;
  key_hash: string;
  key_prefix: string;
  key_last4: string;
  created_at: string;
  updated_at: string;
  rotated_at: string | null;
  last_used_at: string | null;
}

export interface PublicApiKeyRecord {
  id: string;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  name: string;
  callback_url: string | null;
  webhook_secret: string | null;
  valid_to: string;
  status: ApiKeyStatus;
  masked_key: string;
  is_expired: boolean;
  created_at: string;
  updated_at: string;
  rotated_at: string | null;
  last_used_at: string | null;
}

export interface CreateApiKeyInput {
  user_id: string;
  user_name?: string | null;
  user_email?: string | null;
  name: string;
  callback_url?: string | null;
  webhook_secret?: string | null;
  valid_to: string;
  status?: ApiKeyStatus;
}

export interface ApiKeyActor {
  userId: string;
  isAdmin: boolean;
}

export interface UpdateApiKeyInput {
  name?: string;
  callback_url?: string | null;
  webhook_secret?: string | null;
  valid_to?: string;
  status?: ApiKeyStatus;
}

export interface ApiKeyVerificationResult {
  valid: boolean;
  statusCode?: number;
  message?: string;
  apiKey?: PublicApiKeyRecord;
  ownerRole?: 'super_admin' | UserRole;
}

export interface ApiKeyWebhookTarget {
  apiKeyId: string;
  name: string;
  callbackUrl: string;
  webhookSecret: string | null;
}

export class ApiKeyError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'ApiKeyError';
  }
}

const API_KEYS_PATH = 'whatsapp/apiKeys';
const API_KEY_HASH_INDEX_PATH = 'whatsapp/apiKeyHashIndex';
const CACHE_TTL_MS = 15_000;
const LAST_USED_THROTTLE_MS = 60_000;

interface ApiKeyCache {
  loadedAt: number;
  byId: Map<string, StoredApiKeyRecord>;
  hashToId: Map<string, string>;
}

let cache: ApiKeyCache | null = null;
const lastUsedWriteTimestamps = new Map<string, number>();
const ownerStateCache = new Map<
  string,
  { loadedAt: number; exists: boolean; status?: UserStatus; role?: UserRole }
>();

export function invalidateApiKeyCache(): void {
  cache = null;
  ownerStateCache.clear();
}

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new ApiKeyError(
      'Firebase Realtime Database belum dikonfigurasi. API Key dinamis memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

function generateApiKeyId(): string {
  return `ak_${crypto.randomBytes(8).toString('hex')}`;
}

function generateRawApiKey(): string {
  return `tsi_${crypto.randomBytes(24).toString('hex')}`;
}

function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

function maskKey(prefix: string, last4: string): string {
  return `${prefix}...${last4}`;
}

export function normalizeValidTo(value: string | number): string {
  const parsed = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiKeyError('Format valid_to tidak valid. Gunakan format tanggal ISO-8601 atau timestamp.', 400);
  }
  return parsed.toISOString();
}

export function isRecordExpired(record: Pick<StoredApiKeyRecord, 'valid_to'>, nowMs = Date.now()): boolean {
  const expiresAt = Date.parse(record.valid_to);
  if (Number.isNaN(expiresAt)) {
    return true;
  }
  return expiresAt <= nowMs;
}

function toPublicRecord(record: StoredApiKeyRecord, nowMs = Date.now()): PublicApiKeyRecord {
  return {
    id: record.id,
    user_id: record.user_id || 'bootstrap_admin',
    user_name: record.user_name ?? null,
    user_email: record.user_email ?? null,
    name: record.name,
    callback_url: record.callback_url ?? null,
    webhook_secret: record.webhook_secret ?? null,
    valid_to: record.valid_to,
    status: record.status,
    masked_key: maskKey(record.key_prefix, record.key_last4),
    is_expired: isRecordExpired(record, nowMs),
    created_at: record.created_at,
    updated_at: record.updated_at,
    rotated_at: record.rotated_at ?? null,
    last_used_at: record.last_used_at ?? null,
  };
}

function assertActorAccess(record: StoredApiKeyRecord, actor?: ApiKeyActor): void {
  if (!actor || actor.isAdmin) {
    return;
  }
  const ownerId = record.user_id || 'bootstrap_admin';
  if (ownerId !== actor.userId) {
    throw new ApiKeyError('Forbidden: Anda tidak memiliki izin untuk mengakses API Key milik user lain.', 403);
  }
}

async function loadCache(forceRefresh = false): Promise<ApiKeyCache> {
  const now = Date.now();
  if (!forceRefresh && cache && now - cache.loadedAt < CACHE_TTL_MS) {
    return cache;
  }

  const db = requireDb();
  const snapshot = await db.ref(API_KEYS_PATH).get();

  const byId = new Map<string, StoredApiKeyRecord>();
  const hashToId = new Map<string, string>();

  snapshot.forEach((child) => {
    const val = child.val() as Partial<StoredApiKeyRecord> | null;
    if (!val || !child.key || !val.key_hash) {
      return;
    }

    const record: StoredApiKeyRecord = {
      id: val.id || child.key,
      user_id: val.user_id || 'bootstrap_admin',
      user_name: val.user_name ?? null,
      user_email: val.user_email ?? null,
      name: val.name || 'Unnamed API Key',
      callback_url: val.callback_url ?? null,
      webhook_secret: val.webhook_secret ?? null,
      valid_to: val.valid_to || new Date(0).toISOString(),
      status: API_KEY_STATUSES.includes(val.status as ApiKeyStatus)
        ? (val.status as ApiKeyStatus)
        : 'pending',
      key_hash: val.key_hash,
      key_prefix: val.key_prefix || 'tsi_****',
      key_last4: val.key_last4 || '****',
      created_at: val.created_at || new Date(0).toISOString(),
      updated_at: val.updated_at || new Date(0).toISOString(),
      rotated_at: val.rotated_at ?? null,
      last_used_at: val.last_used_at ?? null,
    };

    byId.set(record.id, record);
    hashToId.set(record.key_hash, record.id);
  });

  cache = { loadedAt: now, byId, hashToId };
  return cache;
}

export async function listApiKeys(filters?: {
  status?: ApiKeyStatus;
  userId?: string;
}): Promise<PublicApiKeyRecord[]> {
  const { byId } = await loadCache(true);
  const nowMs = Date.now();
  const results: PublicApiKeyRecord[] = [];

  for (const record of byId.values()) {
    if (filters?.status && record.status !== filters.status) {
      continue;
    }
    if (filters?.userId && (record.user_id || 'bootstrap_admin') !== filters.userId) {
      continue;
    }
    results.push(toPublicRecord(record, nowMs));
  }

  results.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return results;
}

export async function getApiKeyById(id: string, actor?: ApiKeyActor): Promise<PublicApiKeyRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${API_KEYS_PATH}/${id}`).get();
  const record = snapshot.val() as StoredApiKeyRecord | null;

  if (!record) {
    throw new ApiKeyError('API Key tidak ditemukan.', 404);
  }

  const normalized = { ...record, id: record.id || id, user_id: record.user_id || 'bootstrap_admin' };
  assertActorAccess(normalized, actor);
  return toPublicRecord(normalized);
}

export async function createApiKey(
  input: CreateApiKeyInput
): Promise<{ record: PublicApiKeyRecord; api_key: string }> {
  const db = requireDb();

  const id = generateApiKeyId();
  const rawKey = generateRawApiKey();
  const keyHash = hashApiKey(rawKey);
  const nowIso = new Date().toISOString();
  const validToIso = normalizeValidTo(input.valid_to);
  const status: ApiKeyStatus = input.status ?? 'active';
  const callbackUrl = input.callback_url?.trim() || null;
  const webhookSecret = input.webhook_secret?.trim() || generateWebhookSecret();

  const record: StoredApiKeyRecord = {
    id,
    user_id: input.user_id,
    user_name: input.user_name ?? null,
    user_email: input.user_email ?? null,
    name: input.name.trim(),
    callback_url: callbackUrl,
    webhook_secret: webhookSecret,
    valid_to: validToIso,
    status,
    key_hash: keyHash,
    key_prefix: rawKey.slice(0, 10),
    key_last4: rawKey.slice(-4),
    created_at: nowIso,
    updated_at: nowIso,
    rotated_at: null,
    last_used_at: null,
  };

  await db.ref().update({
    [`${API_KEYS_PATH}/${id}`]: record,
    [`${API_KEY_HASH_INDEX_PATH}/${keyHash}`]: id,
  });

  invalidateApiKeyCache();
  logger.info(
    { apiKeyId: id, userId: record.user_id, name: record.name, status: record.status },
    'Dynamic API Key created'
  );

  return {
    record: toPublicRecord(record),
    api_key: rawKey,
  };
}

export async function updateApiKey(
  id: string,
  input: UpdateApiKeyInput,
  actor?: ApiKeyActor
): Promise<PublicApiKeyRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${API_KEYS_PATH}/${id}`).get();
  const existing = snapshot.val() as StoredApiKeyRecord | null;

  if (!existing) {
    throw new ApiKeyError('API Key tidak ditemukan.', 404);
  }

  assertActorAccess(existing, actor);

  const updated: StoredApiKeyRecord = {
    ...existing,
    id: existing.id || id,
    user_id: existing.user_id || 'bootstrap_admin',
    user_name: existing.user_name ?? null,
    user_email: existing.user_email ?? null,
    name: input.name !== undefined ? input.name.trim() : existing.name,
    callback_url:
      input.callback_url !== undefined
        ? input.callback_url?.trim() || null
        : (existing.callback_url ?? null),
    webhook_secret:
      input.webhook_secret !== undefined
        ? input.webhook_secret?.trim() || generateWebhookSecret()
        : (existing.webhook_secret ?? null),
    valid_to: input.valid_to !== undefined ? normalizeValidTo(input.valid_to) : existing.valid_to,
    status: input.status !== undefined ? input.status : existing.status,
    updated_at: new Date().toISOString(),
  };

  await db.ref(`${API_KEYS_PATH}/${id}`).set(updated);
  invalidateApiKeyCache();

  logger.info({ apiKeyId: id, userId: updated.user_id, status: updated.status }, 'Dynamic API Key updated');
  return toPublicRecord(updated);
}

export async function rotateApiKey(
  id: string,
  options?: { valid_to?: string },
  actor?: ApiKeyActor
): Promise<{ record: PublicApiKeyRecord; api_key: string }> {
  const db = requireDb();
  const snapshot = await db.ref(`${API_KEYS_PATH}/${id}`).get();
  const existing = snapshot.val() as StoredApiKeyRecord | null;

  if (!existing) {
    throw new ApiKeyError('API Key tidak ditemukan.', 404);
  }

  assertActorAccess(existing, actor);

  if (existing.status === 'revoke') {
    throw new ApiKeyError(
      'API Key yang berstatus revoke tidak dapat dirotasi. Buat API Key baru atau ubah status terlebih dahulu.',
      400
    );
  }

  const rawKey = generateRawApiKey();
  const newHash = hashApiKey(rawKey);
  const nowIso = new Date().toISOString();

  const updated: StoredApiKeyRecord = {
    ...existing,
    id: existing.id || id,
    user_id: existing.user_id || 'bootstrap_admin',
    user_name: existing.user_name ?? null,
    user_email: existing.user_email ?? null,
    valid_to: options?.valid_to ? normalizeValidTo(options.valid_to) : existing.valid_to,
    key_hash: newHash,
    key_prefix: rawKey.slice(0, 10),
    key_last4: rawKey.slice(-4),
    rotated_at: nowIso,
    updated_at: nowIso,
  };

  const updates: Record<string, unknown> = {
    [`${API_KEYS_PATH}/${id}`]: updated,
    [`${API_KEY_HASH_INDEX_PATH}/${newHash}`]: id,
  };

  if (existing.key_hash && existing.key_hash !== newHash) {
    updates[`${API_KEY_HASH_INDEX_PATH}/${existing.key_hash}`] = null;
  }

  await db.ref().update(updates);
  invalidateApiKeyCache();

  logger.info({ apiKeyId: id, userId: updated.user_id, name: updated.name }, 'Dynamic API Key rotated');

  return {
    record: toPublicRecord(updated),
    api_key: rawKey,
  };
}

export async function deleteApiKey(id: string, actor?: ApiKeyActor): Promise<void> {
  const db = requireDb();
  const snapshot = await db.ref(`${API_KEYS_PATH}/${id}`).get();
  const existing = snapshot.val() as StoredApiKeyRecord | null;

  if (!existing) {
    throw new ApiKeyError('API Key tidak ditemukan.', 404);
  }

  assertActorAccess(existing, actor);

  const updates: Record<string, unknown> = {
    [`${API_KEYS_PATH}/${id}`]: null,
  };

  if (existing.key_hash) {
    updates[`${API_KEY_HASH_INDEX_PATH}/${existing.key_hash}`] = null;
  }

  await db.ref().update(updates);
  lastUsedWriteTimestamps.delete(id);
  invalidateApiKeyCache();

  logger.info({ apiKeyId: id, name: existing.name }, 'Dynamic API Key deleted');
}

function touchLastUsed(id: string): void {
  const now = Date.now();
  const lastWritten = lastUsedWriteTimestamps.get(id) ?? 0;
  if (now - lastWritten < LAST_USED_THROTTLE_MS) {
    return;
  }

  const db = getFirebaseDatabase();
  if (!db) return;

  lastUsedWriteTimestamps.set(id, now);
  const nowIso = new Date(now).toISOString();

  if (cache?.byId.has(id)) {
    const cached = cache.byId.get(id)!;
    cached.last_used_at = nowIso;
  }

  db.ref(`${API_KEYS_PATH}/${id}/last_used_at`)
    .set(nowIso)
    .catch((error) => {
      logger.debug({ error: error instanceof Error ? error.message : error, apiKeyId: id }, 'Failed to update last_used_at');
    });
}

export async function verifyApiKey(rawKey: string): Promise<ApiKeyVerificationResult> {
  const keyHash = hashApiKey(rawKey);
  const { byId, hashToId } = await loadCache(false);

  const id = hashToId.get(keyHash);
  const record = id ? byId.get(id) : undefined;

  if (!record) {
    return {
      valid: false,
      statusCode: 401,
      message: 'Unauthorized: Invalid API Key.',
    };
  }

  if (record.status === 'revoke') {
    return {
      valid: false,
      statusCode: 401,
      message: 'Unauthorized: API Key has been revoked.',
    };
  }

  if (record.status === 'suspend') {
    return {
      valid: false,
      statusCode: 403,
      message: 'Forbidden: API Key is currently suspended.',
    };
  }

  if (record.status === 'pending') {
    return {
      valid: false,
      statusCode: 403,
      message: 'Forbidden: API Key is pending activation.',
    };
  }

  if (isRecordExpired(record)) {
    return {
      valid: false,
      statusCode: 401,
      message: 'Unauthorized: API Key has expired.',
    };
  }

  // Pastikan user pemilik API Key masih aktif dan belum dihapus/ditangguhkan
  let ownerRole: 'super_admin' | UserRole = 'super_admin';
  const ownerId = record.user_id || 'bootstrap_admin';
  if (ownerId !== 'super_admin' && ownerId !== 'bootstrap_admin') {
    const now = Date.now();
    let ownerState = ownerStateCache.get(ownerId);
    if (!ownerState || now - ownerState.loadedAt >= CACHE_TTL_MS) {
      try {
        const owner = await getUserById(ownerId);
        ownerState = {
          loadedAt: now,
          exists: true,
          status: owner.status,
          role: owner.role,
        };
      } catch (err) {
        if (err instanceof UserServiceError && err.statusCode === 404) {
          ownerState = { loadedAt: now, exists: false };
        } else {
          throw err;
        }
      }
      ownerStateCache.set(ownerId, ownerState);
    }

    if (!ownerState.exists) {
      return {
        valid: false,
        statusCode: 401,
        message: 'Unauthorized: Pemilik API Key tidak ditemukan atau telah dihapus.',
      };
    }

    if (ownerState.status === 'suspend') {
      return {
        valid: false,
        statusCode: 403,
        message: 'Forbidden: Akun pemilik API Key sedang ditangguhkan (suspend).',
      };
    }

    if (ownerState.status === 'pending') {
      return {
        valid: false,
        statusCode: 403,
        message: 'Forbidden: Akun pemilik API Key masih berstatus pending.',
      };
    }

    ownerRole = ownerState.role || 'operator';
  }

  touchLastUsed(record.id);

  return {
    valid: true,
    apiKey: toPublicRecord(record),
    ownerRole,
  };
}

export async function updateApiKeysStatusForUser(
  userId: string,
  targetStatus: 'suspend' | 'revoke'
): Promise<number> {
  const db = getFirebaseDatabase();
  if (!db) {
    invalidateApiKeyCache();
    return 0;
  }

  const { byId } = await loadCache(true);
  const nowIso = new Date().toISOString();
  const updates: Record<string, unknown> = {};
  let affected = 0;

  for (const record of byId.values()) {
    if (record.user_id !== userId) continue;
    if (record.status === 'revoke') continue;
    if (targetStatus === 'suspend' && record.status === 'suspend') continue;

    updates[`${API_KEYS_PATH}/${record.id}/status`] = targetStatus;
    updates[`${API_KEYS_PATH}/${record.id}/updated_at`] = nowIso;
    affected += 1;
  }

  if (affected > 0) {
    await db.ref().update(updates);
    logger.info({ userId, targetStatus, affected }, 'Updated API keys status following user status change');
  }

  invalidateApiKeyCache();
  return affected;
}

export async function getActiveWebhookTargets(userId?: string): Promise<ApiKeyWebhookTarget[]> {
  const db = getFirebaseDatabase();
  if (!db) {
    return [];
  }

  try {
    const { byId } = await loadCache(false);
    const nowMs = Date.now();
    const targets: ApiKeyWebhookTarget[] = [];

    for (const record of byId.values()) {
      if (record.status !== 'active') continue;
      if (isRecordExpired(record, nowMs)) continue;
      if (!record.callback_url) continue;
      if (userId && (record.user_id || 'super_admin') !== userId) continue;

      targets.push({
        apiKeyId: record.id,
        name: record.name,
        callbackUrl: record.callback_url,
        webhookSecret: record.webhook_secret ?? null,
      });
    }

    return targets;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error },
      'Failed to load dynamic API key webhook targets'
    );
    return [];
  }
}
