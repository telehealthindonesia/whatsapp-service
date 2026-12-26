import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { whatsAppCore, type ConnectionState } from '../core/baileys.js';
import { logger } from '../utils/logger.js';

export interface WaSessionRecord {
  id: string;
  user_id: string;
  name: string;
  session_key: string;
  is_default: boolean;
  wa_phone?: string | null;
  wa_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface WaSessionWithRuntime extends WaSessionRecord {
  status: ConnectionState;
  is_ready: boolean;
  wa_user: { id: string; name?: string } | null;
  last_connected_at: string | null;
  has_qr_code: boolean;
  pairing_code: string | null;
  last_disconnect: { statusCode: number | null; message: string; at: string } | null;
}

export class WaSessionServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'WaSessionServiceError';
  }
}

const WA_SESSIONS_PATH = 'whatsapp/waSessions';
const USER_WA_SESSIONS_PATH = 'whatsapp/userWaSessions';

// Fallback in-memory storage jika Firebase RTDB tidak dikonfigurasi
const memorySessions = new Map<string, WaSessionRecord>();
const memoryUserIndex = new Map<string, Set<string>>();
let pairedPhoneListenerAttached = false;

function generateSessionId(): string {
  return `ses_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeRecord(id: string, val: Partial<WaSessionRecord>): WaSessionRecord {
  const userId = val.user_id || '';
  return {
    id: val.id || id,
    user_id: userId,
    name: (val.name || 'Sesi Utama').trim(),
    session_key: val.session_key || id,
    is_default: Boolean(val.is_default),
    wa_phone: typeof val.wa_phone === 'string' && val.wa_phone.trim() ? val.wa_phone.trim() : null,
    wa_name: typeof val.wa_name === 'string' && val.wa_name.trim() ? val.wa_name.trim() : null,
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || val.created_at || new Date(0).toISOString(),
  };
}

function sortSessions(items: WaSessionRecord[]): WaSessionRecord[] {
  return items.sort((a, b) => {
    if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
    return Date.parse(a.created_at) - Date.parse(b.created_at);
  });
}

async function fetchSessionRaw(id: string): Promise<WaSessionRecord | null> {
  const db = getFirebaseDatabase();
  if (!db) {
    return memorySessions.get(id) ?? null;
  }
  const snap = await db.ref(`${WA_SESSIONS_PATH}/${id}`).get();
  const val = snap.val() as Partial<WaSessionRecord> | null;
  if (!val) return null;
  return normalizeRecord(id, val);
}

async function saveSessionRecord(record: WaSessionRecord): Promise<void> {
  whatsAppCore.registerSessionOwner(record.session_key, record.user_id);
  if (record.wa_phone !== undefined) {
    whatsAppCore.registerSessionPhone(record.session_key, record.wa_phone ?? null);
  }
  const db = getFirebaseDatabase();
  if (!db) {
    memorySessions.set(record.id, record);
    let set = memoryUserIndex.get(record.user_id);
    if (!set) {
      set = new Set<string>();
      memoryUserIndex.set(record.user_id, set);
    }
    set.add(record.id);
    return;
  }

  await db.ref().update({
    [`${WA_SESSIONS_PATH}/${record.id}`]: record,
    [`${USER_WA_SESSIONS_PATH}/${record.user_id}/${record.id}`]: true,
  });
}

async function listRawUserSessions(userId: string): Promise<WaSessionRecord[]> {
  const db = getFirebaseDatabase();
  if (!db) {
    const ids = memoryUserIndex.get(userId);
    if (!ids) return [];
    const items: WaSessionRecord[] = [];
    for (const id of ids) {
      const rec = memorySessions.get(id);
      if (rec) items.push(rec);
    }
    return sortSessions(items);
  }

  const idxSnap = await db.ref(`${USER_WA_SESSIONS_PATH}/${userId}`).get();
  const idxVal = idxSnap.val() as Record<string, boolean> | null;
  if (!idxVal) return [];

  const ids = Object.keys(idxVal);
  const fetched = await Promise.all(ids.map((id) => fetchSessionRaw(id)));
  const valid = fetched.filter(
    (item): item is WaSessionRecord => item !== null && item.user_id === userId
  );
  for (const item of valid) {
    whatsAppCore.registerSessionOwner(item.session_key, item.user_id);
    whatsAppCore.registerSessionPhone(item.session_key, item.wa_phone ?? null);
  }
  return sortSessions(valid);
}

export async function listAllWaSessions(): Promise<WaSessionRecord[]> {
  const db = getFirebaseDatabase();
  if (!db) {
    const items = Array.from(memorySessions.values());
    for (const item of items) {
      whatsAppCore.registerSessionOwner(item.session_key, item.user_id);
      whatsAppCore.registerSessionPhone(item.session_key, item.wa_phone ?? null);
    }
    return sortSessions(items);
  }

  const snap = await db.ref(WA_SESSIONS_PATH).get();
  const items: WaSessionRecord[] = [];
  snap.forEach((child) => {
    const val = child.val() as Partial<WaSessionRecord> | null;
    if (!val || !child.key) return;
    const rec = normalizeRecord(child.key, val);
    whatsAppCore.registerSessionOwner(rec.session_key, rec.user_id);
    whatsAppCore.registerSessionPhone(rec.session_key, rec.wa_phone ?? null);
    items.push(rec);
  });
  return sortSessions(items);
}

export async function syncSessionPairedPhone(
  sessionKey: string,
  phoneNumber: string | null,
  waName: string | null
): Promise<void> {
  try {
    const all = await listAllWaSessions();
    const target = all.find((s) => s.session_key === sessionKey || s.id === sessionKey);
    if (!target) return;

    const nextPhone = phoneNumber || null;
    const nextName = phoneNumber ? waName || null : null;
    if (target.wa_phone === nextPhone && target.wa_name === nextName) {
      return;
    }

    const nowIso = new Date().toISOString();
    const db = getFirebaseDatabase();
    if (!db) {
      memorySessions.set(target.id, {
        ...target,
        wa_phone: nextPhone,
        wa_name: nextName,
        updated_at: nowIso,
      });
      return;
    }

    await db.ref().update({
      [`${WA_SESSIONS_PATH}/${target.id}/wa_phone`]: nextPhone,
      [`${WA_SESSIONS_PATH}/${target.id}/wa_name`]: nextName,
      [`${WA_SESSIONS_PATH}/${target.id}/updated_at`]: nowIso,
    });
  } catch (err) {
    logger.warn(
      { sessionKey, error: err instanceof Error ? err.message : err },
      'Failed to persist wa_phone for WhatsApp session'
    );
  }
}

export async function hydrateSessionOwners(): Promise<void> {
  if (!pairedPhoneListenerAttached) {
    pairedPhoneListenerAttached = true;
    whatsAppCore.onPairedPhoneChange((sessionKey, phoneNumber, waName) => {
      void syncSessionPairedPhone(sessionKey, phoneNumber, waName);
    });
  }

  try {
    const all = await listAllWaSessions();
    if (all.length > 0) {
      logger.info({ count: all.length }, 'Hydrated WhatsApp multi-session owner mappings');
    }
  } catch (err) {
    logger.warn(
      { error: err instanceof Error ? err.message : err },
      'Failed to hydrate WhatsApp session owner mappings'
    );
  }
}

export async function resolveReadySessionKeyForUser(
  userId: string,
  sessionId?: string | null
): Promise<{ session: WaSessionRecord; sessionKey: string }> {
  const trimmed = sessionId?.trim();
  if (trimmed) {
    const resolved = await resolveSessionForUser(userId, trimmed);
    return { session: resolved.session, sessionKey: resolved.sessionKey };
  }

  const sessions = await ensureDefaultSessionForUser(userId);
  const readyDefault = sessions.find((s) => s.is_default && whatsAppCore.isReady(s.session_key));
  if (readyDefault) {
    return { session: readyDefault, sessionKey: readyDefault.session_key };
  }
  const anyReady = sessions.find((s) => whatsAppCore.isReady(s.session_key));
  if (anyReady) {
    return { session: anyReady, sessionKey: anyReady.session_key };
  }
  const fallback = sessions.find((s) => s.is_default) || sessions[0];
  return { session: fallback, sessionKey: fallback.session_key };
}

/**
 * Memastikan setiap user minimal memiliki 1 sesi default.
 * Untuk kompatibilitas mundur, sesi pertama menggunakan `session_key = userId`
 * agar kredensial lama di `sessions/users/{userId}` tetap terbaca tanpa pairing ulang.
 */
export async function ensureDefaultSessionForUser(userId: string): Promise<WaSessionRecord[]> {
  const existing = await listRawUserSessions(userId);
  if (existing.length > 0) {
    return existing;
  }

  const nowIso = new Date().toISOString();
  const defaultRecord: WaSessionRecord = {
    id: generateSessionId(),
    user_id: userId,
    name: 'Sesi Utama',
    session_key: userId,
    is_default: true,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await saveSessionRecord(defaultRecord);
  logger.info(
    { userId, sessionId: defaultRecord.id, sessionKey: defaultRecord.session_key },
    'Initialized default WhatsApp session slot for user'
  );
  return [defaultRecord];
}

export async function listUserWaSessions(userId: string): Promise<WaSessionRecord[]> {
  return await ensureDefaultSessionForUser(userId);
}

export async function countUserSessionSlots(userId: string): Promise<number> {
  const sessions = await listRawUserSessions(userId);
  // Jika belum ada di DB, user secara efektif punya 1 slot default
  return sessions.length > 0 ? sessions.length : 1;
}

export async function getUserWaSession(
  userId: string,
  sessionId: string
): Promise<WaSessionRecord> {
  const sessions = await ensureDefaultSessionForUser(userId);
  const found = sessions.find((s) => s.id === sessionId || s.session_key === sessionId);
  if (!found) {
    throw new WaSessionServiceError('Sesi WhatsApp tidak ditemukan atau bukan milik akun Anda.', 404);
  }
  return found;
}

export async function resolveSessionForUser(
  userId: string,
  sessionId?: string | null
): Promise<{
  session: WaSessionRecord;
  sessionKey: string;
  slotIndex: number;
  totalSlots: number;
}> {
  const sessions = await ensureDefaultSessionForUser(userId);
  const trimmed = sessionId?.trim();

  if (trimmed) {
    const idx = sessions.findIndex((s) => s.id === trimmed || s.session_key === trimmed);
    if (idx === -1) {
      throw new WaSessionServiceError(
        'Sesi WhatsApp yang dipilih tidak ditemukan atau bukan milik akun Anda.',
        404
      );
    }
    return {
      session: sessions[idx],
      sessionKey: sessions[idx].session_key,
      slotIndex: idx,
      totalSlots: sessions.length,
    };
  }

  const defaultIdx = sessions.findIndex((s) => s.is_default);
  const idx = defaultIdx >= 0 ? defaultIdx : 0;
  return {
    session: sessions[idx],
    sessionKey: sessions[idx].session_key,
    slotIndex: idx,
    totalSlots: sessions.length,
  };
}

export function attachRuntimeState(record: WaSessionRecord): WaSessionWithRuntime {
  const state = whatsAppCore.getState(record.session_key);
  return {
    ...record,
    status: state.status,
    is_ready: whatsAppCore.isReady(record.session_key),
    wa_user: state.user,
    last_connected_at: state.lastConnectedAt,
    has_qr_code: state.qrCode !== null,
    pairing_code: state.pairingCode,
    last_disconnect: state.lastDisconnect,
  };
}

export async function listUserWaSessionsWithRuntime(
  userId: string
): Promise<WaSessionWithRuntime[]> {
  const sessions = await ensureDefaultSessionForUser(userId);
  return sessions.map((rec) => attachRuntimeState(rec));
}

export async function createUserWaSession(
  userId: string,
  name: string
): Promise<WaSessionRecord> {
  const existing = await ensureDefaultSessionForUser(userId);
  const trimmedName = name.trim();
  if (trimmedName.length < 2 || trimmedName.length > 60) {
    throw new WaSessionServiceError('Nama sesi harus antara 2 hingga 60 karakter.', 400);
  }

  const nowIso = new Date().toISOString();
  const id = generateSessionId();
  const record: WaSessionRecord = {
    id,
    user_id: userId,
    name: trimmedName,
    session_key: id,
    is_default: existing.length === 0,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await saveSessionRecord(record);
  logger.info(
    { userId, sessionId: record.id, name: record.name, totalSlots: existing.length + 1 },
    'Created new WhatsApp session slot for user'
  );
  return record;
}

export async function renameUserWaSession(
  userId: string,
  sessionId: string,
  name: string
): Promise<WaSessionRecord> {
  const existing = await getUserWaSession(userId, sessionId);
  const trimmedName = name.trim();
  if (trimmedName.length < 2 || trimmedName.length > 60) {
    throw new WaSessionServiceError('Nama sesi harus antara 2 hingga 60 karakter.', 400);
  }

  const updated: WaSessionRecord = {
    ...existing,
    name: trimmedName,
    updated_at: new Date().toISOString(),
  };

  await saveSessionRecord(updated);
  return updated;
}

export async function setDefaultUserWaSession(
  userId: string,
  sessionId: string
): Promise<WaSessionRecord> {
  const sessions = await ensureDefaultSessionForUser(userId);
  const target = sessions.find((s) => s.id === sessionId);
  if (!target) {
    throw new WaSessionServiceError('Sesi WhatsApp tidak ditemukan.', 404);
  }

  const nowIso = new Date().toISOString();
  const db = getFirebaseDatabase();
  if (!db) {
    for (const s of sessions) {
      const next: WaSessionRecord = {
        ...s,
        is_default: s.id === target.id,
        updated_at: nowIso,
      };
      memorySessions.set(s.id, next);
    }
    return { ...target, is_default: true, updated_at: nowIso };
  }

  const updates: Record<string, unknown> = {};
  for (const s of sessions) {
    updates[`${WA_SESSIONS_PATH}/${s.id}/is_default`] = s.id === target.id;
    updates[`${WA_SESSIONS_PATH}/${s.id}/updated_at`] = nowIso;
  }
  await db.ref().update(updates);
  return { ...target, is_default: true, updated_at: nowIso };
}

export async function deleteUserWaSession(
  userId: string,
  sessionId: string
): Promise<{ deleted_id: string }> {
  const sessions = await ensureDefaultSessionForUser(userId);
  if (sessions.length <= 1) {
    throw new WaSessionServiceError(
      'Minimal harus ada 1 sesi WhatsApp. Gunakan Logout jika ingin mengganti nomor pada sesi ini.',
      400
    );
  }

  const target = sessions.find((s) => s.id === sessionId);
  if (!target) {
    throw new WaSessionServiceError('Sesi WhatsApp tidak ditemukan.', 404);
  }

  // Logout & hapus instance Baileys + kredensial
  await whatsAppCore.removeSession(target.session_key);

  const remaining = sessions.filter((s) => s.id !== target.id);
  const needsNewDefault = target.is_default && remaining.length > 0;
  const nowIso = new Date().toISOString();

  const db = getFirebaseDatabase();
  if (!db) {
    memorySessions.delete(target.id);
    memoryUserIndex.get(userId)?.delete(target.id);
    if (needsNewDefault) {
      const nextDef = { ...remaining[0], is_default: true, updated_at: nowIso };
      memorySessions.set(nextDef.id, nextDef);
    }
  } else {
    const updates: Record<string, unknown> = {
      [`${WA_SESSIONS_PATH}/${target.id}`]: null,
      [`${USER_WA_SESSIONS_PATH}/${userId}/${target.id}`]: null,
    };
    if (needsNewDefault) {
      updates[`${WA_SESSIONS_PATH}/${remaining[0].id}/is_default`] = true;
      updates[`${WA_SESSIONS_PATH}/${remaining[0].id}/updated_at`] = nowIso;
    }
    await db.ref().update(updates);
  }

  logger.info(
    { userId, deletedSessionId: target.id, sessionKey: target.session_key },
    'Deleted WhatsApp session slot for user'
  );
  return { deleted_id: target.id };
}
