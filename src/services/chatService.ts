import crypto from 'node:crypto';
import type { Response as ExpressResponse } from 'express';
import { getFirebaseDatabase } from './firebaseDb.js';
import { getDashboardAccountInfo } from './dashboardAuth.js';
import { listUsers } from './userService.js';
import { listContacts } from './contactService.js';
import { listAllWaSessions } from './waSessionService.js';
import { cleanPhoneNumber } from '../utils/phone.js';
import { redisConnection } from '../queues/redis.js';
import { logger } from '../utils/logger.js';
import {
  computePublicKeyFingerprint,
  decryptServerMessage,
  encryptServerMessage,
  type EcdhPublicJwk,
} from './chatCrypto.js';

export type ChatEncryptionMode = 'e2ee' | 'server_aes';
export type ChatMessageStatus = 'sent' | 'delivered' | 'read';

export interface StoredUserKeyRecord {
  userId: string;
  publicKey: EcdhPublicJwk;
  fingerprint: string;
  updatedAt: number;
}

export interface StoredChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  recipientId: string;
  encryptionMode: ChatEncryptionMode;
  algorithm: string;
  ciphertext: string;
  iv: string;
  senderPublicKey: EcdhPublicJwk | null;
  recipientPublicKey: EcdhPublicJwk | null;
  senderKeyFingerprint: string | null;
  recipientKeyFingerprint: string | null;
  status: ChatMessageStatus;
  createdAt: number;
  readAt: number | null;
}

export interface ChatMessageDto extends StoredChatMessage {
  /** Only populated for server_aes fallback messages; ALWAYS null for e2ee messages. */
  decryptedText: string | null;
}

export interface ChatContactDto {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  role: string;
  avatarUrl: string | null;
  online: boolean;
  lastSeen: number | null;
  hasE2eeKey: boolean;
  publicKey: EcdhPublicJwk | null;
  keyFingerprint: string | null;
  conversationId: string;
  lastMessageAt: number | null;
  lastSenderId: string | null;
  lastEncryptionMode: ChatEncryptionMode | null;
  unreadCount: number;
}

export interface ChatAddressBookMatchDto extends ChatContactDto {
  contactId: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string | null;
  matchedBy: 'email' | 'phone';
  hasChatted: boolean;
}

export interface ChatAddressBookUnmatchedDto {
  contactId: string;
  name: string;
  phone: string;
  email: string | null;
}

interface ConversationMetaRecord {
  conversationId: string;
  participants: Record<string, boolean>;
  lastMessageAt: number;
  lastSenderId: string;
  lastEncryptionMode: ChatEncryptionMode;
  unread?: Record<string, number>;
}

export class ChatServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'ChatServiceError';
  }
}

const CHAT_ROOT = 'whatsapp/internalChat';
const KEYS_PATH = `${CHAT_ROOT}/keys`;
const PRESENCE_PATH = `${CHAT_ROOT}/presence`;
const CONVERSATIONS_PATH = `${CHAT_ROOT}/conversations`;
const MESSAGES_PATH = `${CHAT_ROOT}/messages`;

const PRESENCE_REDIS_PREFIX = 'tsi:chat:presence:';
const PRESENCE_TTL_MS = 50_000;
const PRESENCE_TTL_SEC = 55;

// Active SSE streams per userId
const sseClients = new Map<string, Set<ExpressResponse>>();
// In-memory presence heartbeat tracking (userId -> last heartbeat timestamp)
const heartbeatTimestamps = new Map<string, number>();
// Last known online state to avoid redundant presence broadcasts
const knownOnlineState = new Map<string, boolean>();

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new ChatServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Fitur chat internal memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function sanitizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function buildConversationId(userA: string, userB: string): string {
  const pair = [sanitizeKey(userA), sanitizeKey(userB)].sort();
  return `${pair[0]}__${pair[1]}`;
}

function generateMessageId(): string {
  return `cmsg_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function writeSseEvent(res: ExpressResponse, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Connection likely closed; cleanup happens on 'close'
  }
}

export function sendEventToUser(userId: string, event: string, data: unknown): boolean {
  const clients = sseClients.get(userId);
  if (!clients || clients.size === 0) return false;
  for (const res of clients) {
    writeSseEvent(res, event, data);
  }
  return true;
}

export function broadcastEvent(event: string, data: unknown, excludeUserId?: string): void {
  for (const [uid, clients] of sseClients.entries()) {
    if (excludeUserId && uid === excludeUserId) continue;
    for (const res of clients) {
      writeSseEvent(res, event, data);
    }
  }
}

export function isUserOnlineNow(userId: string): boolean {
  const clients = sseClients.get(userId);
  if (clients && clients.size > 0) return true;

  const lastBeat = heartbeatTimestamps.get(userId);
  if (lastBeat && Date.now() - lastBeat <= PRESENCE_TTL_MS) {
    return true;
  }
  return false;
}

async function persistLastSeen(userId: string, timestamp: number): Promise<void> {
  const db = getFirebaseDatabase();
  if (!db) return;
  try {
    await db.ref(`${PRESENCE_PATH}/${sanitizeKey(userId)}`).set({
      userId,
      lastSeen: timestamp,
    });
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error, userId },
      'Failed to persist chat lastSeen'
    );
  }
}

async function setRedisOnline(userId: string, online: boolean): Promise<void> {
  try {
    const key = `${PRESENCE_REDIS_PREFIX}${userId}`;
    if (online) {
      await redisConnection.set(key, String(Date.now()), 'EX', PRESENCE_TTL_SEC);
    } else {
      await redisConnection.del(key);
    }
  } catch {
    // Non-fatal: in-memory presence still works
  }
}

function notifyPresenceChange(userId: string, online: boolean, lastSeen: number): void {
  const prev = knownOnlineState.get(userId);
  knownOnlineState.set(userId, online);
  if (prev !== online) {
    broadcastEvent('presence.update', {
      userId,
      online,
      lastSeen,
    });
  }
}

export async function recordUserHeartbeat(userId: string): Promise<{ online: boolean; lastSeen: number }> {
  const now = Date.now();
  heartbeatTimestamps.set(userId, now);
  void setRedisOnline(userId, true);
  notifyPresenceChange(userId, true, now);
  return { online: true, lastSeen: now };
}

export async function markUserOffline(userId: string): Promise<void> {
  const now = Date.now();
  heartbeatTimestamps.delete(userId);

  const clients = sseClients.get(userId);
  if (clients) {
    for (const res of clients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.delete(userId);
  }

  await setRedisOnline(userId, false);
  await persistLastSeen(userId, now);
  notifyPresenceChange(userId, false, now);
}

export function registerChatStream(userId: string, res: ExpressResponse): () => void {
  let clients = sseClients.get(userId);
  if (!clients) {
    clients = new Set();
    sseClients.set(userId, clients);
  }
  clients.add(res);

  const now = Date.now();
  heartbeatTimestamps.set(userId, now);
  void setRedisOnline(userId, true);
  notifyPresenceChange(userId, true, now);

  // Send initial connected event
  writeSseEvent(res, 'connected', { userId, serverTime: now });

  // Keep-alive comment every 25s to keep proxies/browsers alive
  const keepAliveTimer = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
      heartbeatTimestamps.set(userId, Date.now());
      void setRedisOnline(userId, true);
    } catch {
      clearInterval(keepAliveTimer);
    }
  }, 25_000);

  const cleanup = () => {
    clearInterval(keepAliveTimer);
    const set = sseClients.get(userId);
    if (set) {
      set.delete(res);
      if (set.size === 0) {
        sseClients.delete(userId);
        // If no other active SSE tabs, mark offline after short grace or immediately if no heartbeat
        const disconnectTime = Date.now();
        heartbeatTimestamps.delete(userId);
        void setRedisOnline(userId, false);
        void persistLastSeen(userId, disconnectTime);
        notifyPresenceChange(userId, false, disconnectTime);
      }
    }
  };

  return cleanup;
}

// Periodic reaper for stale HTTP heartbeats (e.g. user closed browser while on another page)
const presenceReaper = setInterval(() => {
  const now = Date.now();
  for (const [userId, ts] of heartbeatTimestamps.entries()) {
    const hasSse = (sseClients.get(userId)?.size ?? 0) > 0;
    if (!hasSse && now - ts > PRESENCE_TTL_MS) {
      heartbeatTimestamps.delete(userId);
      void persistLastSeen(userId, ts);
      notifyPresenceChange(userId, false, ts);
    }
  }
}, 20_000);
presenceReaper.unref?.();

export async function getAllEligibleUsers(): Promise<
  Array<{
    id: string;
    name: string;
    username: string | null;
    email: string | null;
    role: string;
    avatarUrl: string | null;
  }>
> {
  const superAdminAccount = getDashboardAccountInfo();
  const users: Array<{
    id: string;
    name: string;
    username: string | null;
    email: string | null;
    role: string;
    avatarUrl: string | null;
  }> = [
    {
      id: 'super_admin',
      name: 'Super Admin',
      username: superAdminAccount.username,
      email: null,
      role: 'super_admin',
      avatarUrl: null,
    },
  ];

  const dbUsers = await listUsers({ status: 'active' });
  for (const u of dbUsers) {
    users.push({
      id: u.id,
      name: u.name,
      username: u.username,
      email: u.email,
      role: u.role,
      avatarUrl: u.avatar_url,
    });
  }

  return users;
}

async function assertValidPeerUser(currentUserId: string, peerId: string): Promise<void> {
  if (!peerId || peerId === currentUserId) {
    throw new ChatServiceError('Target user tidak valid.', 400);
  }
  const allUsers = await getAllEligibleUsers();
  const found = allUsers.find((u) => u.id === peerId);
  if (!found) {
    throw new ChatServiceError('User tujuan tidak ditemukan atau tidak aktif.', 404);
  }
}

interface EligibleUserProfile {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  role: string;
  avatarUrl: string | null;
}

async function buildContactToUserMatcher(
  currentUserId: string,
  allUsers?: EligibleUserProfile[]
): Promise<{
  userByEmail: Map<string, EligibleUserProfile>;
  userByPhone: Map<string, EligibleUserProfile>;
}> {
  const [users, sessions] = await Promise.all([
    allUsers ? Promise.resolve(allUsers) : getAllEligibleUsers(),
    listAllWaSessions(),
  ]);

  const userById = new Map<string, EligibleUserProfile>();
  const userByEmail = new Map<string, EligibleUserProfile>();
  for (const u of users) {
    if (u.id === currentUserId) continue;
    userById.set(u.id, u);
    if (u.email) {
      userByEmail.set(u.email.trim().toLowerCase(), u);
    }
  }

  const userByPhone = new Map<string, EligibleUserProfile>();
  for (const s of sessions) {
    if (!s.wa_phone || s.user_id === currentUserId) continue;
    const owner = userById.get(s.user_id);
    if (!owner) continue;
    const cleaned = cleanPhoneNumber(s.wa_phone);
    if (cleaned && !userByPhone.has(cleaned)) {
      userByPhone.set(cleaned, owner);
    }
  }

  return { userByEmail, userByPhone };
}

export async function getAllowedPeerIdsForUser(currentUserId: string): Promise<Set<string>> {
  const db = requireDb();
  const [allUsers, myContacts, convSnap] = await Promise.all([
    getAllEligibleUsers(),
    listContacts(currentUserId),
    db.ref(CONVERSATIONS_PATH).get(),
  ]);

  const allowed = new Set<string>();
  const { userByEmail, userByPhone } = await buildContactToUserMatcher(currentUserId, allUsers);

  // 1. Users matched in currentUser's personal address book (/contacts)
  for (const c of myContacts) {
    const byEmail = c.email ? userByEmail.get(c.email.trim().toLowerCase()) : undefined;
    const byPhone = c.phone ? userByPhone.get(cleanPhoneNumber(c.phone)) : undefined;
    const matched = byEmail || byPhone;
    if (matched && matched.id !== currentUserId) {
      allowed.add(matched.id);
    }
  }

  // 2. Users with whom currentUser already has an existing conversation
  const myKey = sanitizeKey(currentUserId);
  convSnap.forEach((child) => {
    const val = child.val() as ConversationMetaRecord | null;
    if (!val?.lastMessageAt || !val.participants?.[myKey]) return;
    for (const user of allUsers) {
      if (user.id === currentUserId) continue;
      if (val.participants[sanitizeKey(user.id)]) {
        allowed.add(user.id);
      }
    }
  });

  return allowed;
}

export async function assertCanChatWithPeer(currentUserId: string, peerId: string): Promise<void> {
  await assertValidPeerUser(currentUserId, peerId);

  const db = requireDb();
  const convId = buildConversationId(currentUserId, peerId);
  const convSnap = await db.ref(`${CONVERSATIONS_PATH}/${convId}/lastMessageAt`).get();
  if (convSnap.exists() && Boolean(convSnap.val())) {
    return;
  }

  const allowedIds = await getAllowedPeerIdsForUser(currentUserId);
  if (!allowedIds.has(peerId)) {
    throw new ChatServiceError(
      'Anda hanya dapat memulai chat dengan seseorang yang terdaftar di Contact Anda atau yang sudah pernah chat dengan Anda.',
      403
    );
  }
}

export async function registerUserPublicKey(
  userId: string,
  publicKey: EcdhPublicJwk
): Promise<StoredUserKeyRecord> {
  const db = requireDb();
  const fingerprint = computePublicKeyFingerprint(publicKey);
  const record: StoredUserKeyRecord = {
    userId,
    publicKey,
    fingerprint,
    updatedAt: Date.now(),
  };

  await db.ref(`${KEYS_PATH}/${sanitizeKey(userId)}`).set(record);

  broadcastEvent(
    'key.updated',
    {
      userId,
      publicKey,
      fingerprint,
      updatedAt: record.updatedAt,
    },
    userId
  );

  return record;
}

export async function getUserPublicKey(userId: string): Promise<StoredUserKeyRecord | null> {
  const db = requireDb();
  const snap = await db.ref(`${KEYS_PATH}/${sanitizeKey(userId)}`).get();
  const val = snap.val() as StoredUserKeyRecord | null;
  return val || null;
}

export async function listChatContacts(currentUserId: string): Promise<{
  contacts: ChatContactDto[];
  onlineCount: number;
  totalCount: number;
}> {
  const db = requireDb();

  const [allUsers, keysSnap, presenceSnap, convSnap] = await Promise.all([
    getAllEligibleUsers(),
    db.ref(KEYS_PATH).get(),
    db.ref(PRESENCE_PATH).get(),
    db.ref(CONVERSATIONS_PATH).get(),
  ]);

  const keysMap = new Map<string, StoredUserKeyRecord>();
  keysSnap.forEach((child) => {
    const val = child.val() as StoredUserKeyRecord | null;
    if (val?.userId) {
      keysMap.set(val.userId, val);
    }
  });

  const lastSeenMap = new Map<string, number>();
  presenceSnap.forEach((child) => {
    const val = child.val() as { userId?: string; lastSeen?: number } | null;
    if (val?.userId && typeof val.lastSeen === 'number') {
      lastSeenMap.set(val.userId, val.lastSeen);
    }
  });

  const convMap = new Map<string, ConversationMetaRecord>();
  convSnap.forEach((child) => {
    const val = child.val() as ConversationMetaRecord | null;
    if (val?.conversationId) {
      convMap.set(val.conversationId, val);
    }
  });

  const contacts: ChatContactDto[] = [];
  let onlineCount = 0;

  for (const user of allUsers) {
    if (user.id === currentUserId) continue;

    const convId = buildConversationId(currentUserId, user.id);
    const conv = convMap.get(convId) || null;
    // Hanya tampilkan user yang sudah pernah memiliki riwayat chat
    if (!conv || !conv.lastMessageAt) continue;

    const online = isUserOnlineNow(user.id);
    if (online) onlineCount++;

    const keyRecord = keysMap.get(user.id) || null;
    const unreadCount = conv.unread?.[sanitizeKey(currentUserId)] ?? 0;

    contacts.push({
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      avatarUrl: user.avatarUrl,
      online,
      lastSeen: online ? Date.now() : (lastSeenMap.get(user.id) ?? null),
      hasE2eeKey: Boolean(keyRecord?.publicKey),
      publicKey: keyRecord?.publicKey ?? null,
      keyFingerprint: keyRecord?.fingerprint ?? null,
      conversationId: convId,
      lastMessageAt: conv.lastMessageAt ?? null,
      lastSenderId: conv.lastSenderId ?? null,
      lastEncryptionMode: conv.lastEncryptionMode ?? null,
      unreadCount,
    });
  }

  // Sort: unread first, then most recent message, then online, then name
  contacts.sort((a, b) => {
    if (a.unreadCount > 0 && b.unreadCount === 0) return -1;
    if (b.unreadCount > 0 && a.unreadCount === 0) return 1;
    if ((b.lastMessageAt ?? 0) !== (a.lastMessageAt ?? 0)) {
      return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
    }
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    contacts,
    onlineCount,
    totalCount: contacts.length,
  };
}

export async function searchChatAddressBook(
  currentUserId: string,
  search?: string
): Promise<{
  contacts: ChatAddressBookMatchDto[];
  unmatched: ChatAddressBookUnmatchedDto[];
  totalAddressBookContacts: number;
}> {
  const db = requireDb();

  const [myContacts, allUsers, keysSnap, presenceSnap, convSnap] = await Promise.all([
    listContacts(currentUserId, search),
    getAllEligibleUsers(),
    db.ref(KEYS_PATH).get(),
    db.ref(PRESENCE_PATH).get(),
    db.ref(CONVERSATIONS_PATH).get(),
  ]);

  const { userByEmail, userByPhone } = await buildContactToUserMatcher(currentUserId, allUsers);

  const keysMap = new Map<string, StoredUserKeyRecord>();
  keysSnap.forEach((child) => {
    const val = child.val() as StoredUserKeyRecord | null;
    if (val?.userId) keysMap.set(val.userId, val);
  });

  const lastSeenMap = new Map<string, number>();
  presenceSnap.forEach((child) => {
    const val = child.val() as { userId?: string; lastSeen?: number } | null;
    if (val?.userId && typeof val.lastSeen === 'number') {
      lastSeenMap.set(val.userId, val.lastSeen);
    }
  });

  const convMap = new Map<string, ConversationMetaRecord>();
  convSnap.forEach((child) => {
    const val = child.val() as ConversationMetaRecord | null;
    if (val?.conversationId) convMap.set(val.conversationId, val);
  });

  const matched: ChatAddressBookMatchDto[] = [];
  const unmatched: ChatAddressBookUnmatchedDto[] = [];
  const seenUserIds = new Set<string>();

  for (const c of myContacts) {
    const byEmail = c.email ? userByEmail.get(c.email.trim().toLowerCase()) : undefined;
    const byPhone = c.phone ? userByPhone.get(cleanPhoneNumber(c.phone)) : undefined;
    const targetUser = byEmail || byPhone;
    const matchedBy: 'email' | 'phone' | null = byEmail ? 'email' : byPhone ? 'phone' : null;

    if (!targetUser || !matchedBy) {
      if (unmatched.length < 25) {
        unmatched.push({
          contactId: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email,
        });
      }
      continue;
    }

    if (seenUserIds.has(targetUser.id)) continue;
    seenUserIds.add(targetUser.id);

    const online = isUserOnlineNow(targetUser.id);
    const keyRecord = keysMap.get(targetUser.id) || null;
    const convId = buildConversationId(currentUserId, targetUser.id);
    const conv = convMap.get(convId) || null;
    const unreadCount = conv?.unread?.[sanitizeKey(currentUserId)] ?? 0;

    matched.push({
      id: targetUser.id,
      name: targetUser.name,
      username: targetUser.username,
      email: targetUser.email,
      role: targetUser.role,
      avatarUrl: targetUser.avatarUrl,
      online,
      lastSeen: online ? Date.now() : (lastSeenMap.get(targetUser.id) ?? null),
      hasE2eeKey: Boolean(keyRecord?.publicKey),
      publicKey: keyRecord?.publicKey ?? null,
      keyFingerprint: keyRecord?.fingerprint ?? null,
      conversationId: convId,
      lastMessageAt: conv?.lastMessageAt ?? null,
      lastSenderId: conv?.lastSenderId ?? null,
      lastEncryptionMode: conv?.lastEncryptionMode ?? null,
      unreadCount,
      contactId: c.id,
      contactName: c.name,
      contactPhone: c.phone,
      contactEmail: c.email,
      matchedBy,
      hasChatted: Boolean(conv?.lastMessageAt),
    });
  }

  matched.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.contactName.localeCompare(b.contactName);
  });

  return {
    contacts: matched,
    unmatched,
    totalAddressBookContacts: myContacts.length,
  };
}

function hydrateMessageDto(msg: StoredChatMessage): ChatMessageDto {
  if (msg.encryptionMode === 'server_aes') {
    try {
      const plaintext = decryptServerMessage(msg.ciphertext, msg.iv, msg.conversationId);
      return { ...msg, decryptedText: plaintext };
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : error, messageId: msg.id },
        'Failed to decrypt server_aes chat message'
      );
      return { ...msg, decryptedText: '[Gagal mendekripsi pesan]' };
    }
  }

  // E2EE messages are NEVER decrypted on the server
  return { ...msg, decryptedText: null };
}

export async function getConversationMessages(
  currentUserId: string,
  peerId: string,
  limit = 100
): Promise<{
  conversationId: string;
  messages: ChatMessageDto[];
}> {
  const db = requireDb();
  await assertCanChatWithPeer(currentUserId, peerId);

  const conversationId = buildConversationId(currentUserId, peerId);
  const safeLimit = Math.min(Math.max(limit, 1), 200);

  const snapshot = await db
    .ref(`${MESSAGES_PATH}/${conversationId}`)
    .orderByKey()
    .limitToLast(safeLimit)
    .get();

  const items: ChatMessageDto[] = [];
  snapshot.forEach((child) => {
    const val = child.val() as StoredChatMessage | null;
    if (!val) return;
    items.push(hydrateMessageDto(val));
  });

  items.sort((a, b) => a.createdAt - b.createdAt);

  return {
    conversationId,
    messages: items,
  };
}

export interface SendChatMessageInput {
  encryptionMode: ChatEncryptionMode;
  // For E2EE mode (encrypted on client browser using ECDH P-256 + AES-256-GCM)
  ciphertext?: string;
  iv?: string;
  senderPublicKey?: EcdhPublicJwk;
  recipientPublicKey?: EcdhPublicJwk;
  // For server_aes fallback mode (encrypted on server using AES-256-GCM before saving to DB)
  plaintext?: string;
}

export async function sendChatMessage(
  senderId: string,
  recipientId: string,
  input: SendChatMessageInput
): Promise<ChatMessageDto> {
  const db = requireDb();
  await assertCanChatWithPeer(senderId, recipientId);

  const conversationId = buildConversationId(senderId, recipientId);
  const now = Date.now();
  const id = generateMessageId();
  const recipientOnline = isUserOnlineNow(recipientId);

  let record: StoredChatMessage;

  if (input.encryptionMode === 'e2ee') {
    if (!input.ciphertext || !input.iv || !input.senderPublicKey || !input.recipientPublicKey) {
      throw new ChatServiceError(
        'Payload enkripsi E2EE tidak lengkap (ciphertext, iv, senderPublicKey, recipientPublicKey wajib diisi).',
        400
      );
    }

    record = {
      id,
      conversationId,
      senderId,
      recipientId,
      encryptionMode: 'e2ee',
      algorithm: 'ECDH-P256-AES-256-GCM',
      ciphertext: input.ciphertext,
      iv: input.iv,
      senderPublicKey: input.senderPublicKey,
      recipientPublicKey: input.recipientPublicKey,
      senderKeyFingerprint: computePublicKeyFingerprint(input.senderPublicKey),
      recipientKeyFingerprint: computePublicKeyFingerprint(input.recipientPublicKey),
      status: recipientOnline ? 'delivered' : 'sent',
      createdAt: now,
      readAt: null,
    };
  } else {
    const text = (input.plaintext || '').trim();
    if (!text) {
      throw new ChatServiceError('Isi pesan tidak boleh kosong.', 400);
    }
    if (text.length > 4000) {
      throw new ChatServiceError('Pesan maksimal 4000 karakter.', 400);
    }

    const encrypted = encryptServerMessage(text, conversationId);
    record = {
      id,
      conversationId,
      senderId,
      recipientId,
      encryptionMode: 'server_aes',
      algorithm: 'AES-256-GCM',
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      senderPublicKey: null,
      recipientPublicKey: null,
      senderKeyFingerprint: null,
      recipientKeyFingerprint: null,
      status: recipientOnline ? 'delivered' : 'sent',
      createdAt: now,
      readAt: null,
    };
  }

  // Read current unread count for recipient
  const convRef = db.ref(`${CONVERSATIONS_PATH}/${conversationId}`);
  const convSnap = await convRef.get();
  const existingConv = convSnap.val() as ConversationMetaRecord | null;
  const recipientKey = sanitizeKey(recipientId);
  const senderKey = sanitizeKey(senderId);
  const nextUnread = (existingConv?.unread?.[recipientKey] ?? 0) + 1;

  const updates: Record<string, unknown> = {
    [`${MESSAGES_PATH}/${conversationId}/${id}`]: record,
    [`${CONVERSATIONS_PATH}/${conversationId}/conversationId`]: conversationId,
    [`${CONVERSATIONS_PATH}/${conversationId}/participants/${senderKey}`]: true,
    [`${CONVERSATIONS_PATH}/${conversationId}/participants/${recipientKey}`]: true,
    [`${CONVERSATIONS_PATH}/${conversationId}/lastMessageAt`]: now,
    [`${CONVERSATIONS_PATH}/${conversationId}/lastSenderId`]: senderId,
    [`${CONVERSATIONS_PATH}/${conversationId}/lastEncryptionMode`]: record.encryptionMode,
    [`${CONVERSATIONS_PATH}/${conversationId}/unread/${recipientKey}`]: nextUnread,
  };

  await db.ref().update(updates);

  const dto = hydrateMessageDto(record);

  // Push real-time event to recipient (and other tabs of sender)
  sendEventToUser(recipientId, 'message.new', dto);
  sendEventToUser(senderId, 'message.sent', dto);

  return dto;
}

export async function markConversationRead(
  currentUserId: string,
  peerId: string
): Promise<{ updatedCount: number; readAt: number }> {
  const db = requireDb();
  await assertCanChatWithPeer(currentUserId, peerId);

  const conversationId = buildConversationId(currentUserId, peerId);
  const readAt = Date.now();

  const snapshot = await db
    .ref(`${MESSAGES_PATH}/${conversationId}`)
    .orderByKey()
    .limitToLast(100)
    .get();

  const updates: Record<string, unknown> = {
    [`${CONVERSATIONS_PATH}/${conversationId}/unread/${sanitizeKey(currentUserId)}`]: 0,
  };

  const readIds: string[] = [];
  snapshot.forEach((child) => {
    const val = child.val() as StoredChatMessage | null;
    if (!val || !child.key) return;
    if (val.recipientId === currentUserId && val.status !== 'read') {
      updates[`${MESSAGES_PATH}/${conversationId}/${child.key}/status`] = 'read';
      updates[`${MESSAGES_PATH}/${conversationId}/${child.key}/readAt`] = readAt;
      readIds.push(val.id);
    }
  });

  await db.ref().update(updates);

  if (readIds.length > 0) {
    sendEventToUser(peerId, 'messages.read', {
      conversationId,
      readerId: currentUserId,
      messageIds: readIds,
      readAt,
    });
  }

  return { updatedCount: readIds.length, readAt };
}

export async function emitTypingStatus(
  senderId: string,
  recipientId: string,
  isTyping: boolean
): Promise<void> {
  await assertCanChatWithPeer(senderId, recipientId);
  sendEventToUser(recipientId, 'typing.update', {
    senderId,
    isTyping,
    timestamp: Date.now(),
  });
}
