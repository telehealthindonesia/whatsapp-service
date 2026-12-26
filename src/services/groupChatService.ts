import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { logger } from '../utils/logger.js';
import { decryptServerMessage, encryptServerMessage } from './chatCrypto.js';
import {
  ChatServiceError,
  getAllEligibleUsers,
  getAllowedPeerIdsForUser,
  isUserOnlineNow,
  sendEventToUser,
} from './chatService.js';

export type GroupMemberRole = 'owner' | 'admin' | 'member';
export type GroupMessageType = 'text' | 'system';

export interface StoredGroupMember {
  userId: string;
  role: GroupMemberRole;
  joinedAt: number;
  addedBy: string;
}

export interface StoredGroupRecord {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  members: Record<string, StoredGroupMember>;
  lastMessageAt: number | null;
  lastSenderId: string | null;
  lastSenderName: string | null;
  unread?: Record<string, number>;
  createdAt: number;
  updatedAt: number;
}

export interface StoredGroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  type: GroupMessageType;
  encryptionMode: 'server_aes';
  algorithm: 'AES-256-GCM';
  ciphertext: string;
  iv: string;
  createdAt: number;
}

export interface GroupMessageDto extends StoredGroupMessage {
  decryptedText: string;
}

export interface GroupMemberDto {
  userId: string;
  name: string;
  username: string | null;
  email: string | null;
  appRole: string;
  avatarUrl: string | null;
  role: GroupMemberRole;
  online: boolean;
  joinedAt: number;
  addedBy: string;
}

export interface GroupDto {
  id: string;
  name: string;
  description: string | null;
  createdBy: string;
  myRole: GroupMemberRole;
  isAdmin: boolean;
  isOwner: boolean;
  memberCount: number;
  adminCount: number;
  onlineCount: number;
  members: GroupMemberDto[];
  lastMessageAt: number | null;
  lastSenderId: string | null;
  lastSenderName: string | null;
  unreadCount: number;
  createdAt: number;
  updatedAt: number;
}

const CHAT_ROOT = 'whatsapp/internalChat';
const GROUPS_PATH = `${CHAT_ROOT}/groups`;
const GROUP_MESSAGES_PATH = `${CHAT_ROOT}/groupMessages`;

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new ChatServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Fitur group chat memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function sanitizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function generateGroupId(): string {
  return `grp_${crypto.randomBytes(8).toString('hex')}`;
}

function generateGroupMessageId(): string {
  return `gmsg_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function isGroupAdminRole(role?: GroupMemberRole | null): boolean {
  return role === 'owner' || role === 'admin';
}

function getMemberRecord(group: StoredGroupRecord, userId: string): StoredGroupMember | null {
  if (!group.members) return null;
  return group.members[sanitizeKey(userId)] || null;
}

function getGroupMemberIds(group: StoredGroupRecord): string[] {
  if (!group.members) return [];
  return Object.values(group.members).map((m) => m.userId);
}

async function getRawGroupOrThrow(groupId: string): Promise<StoredGroupRecord> {
  const db = requireDb();
  const snap = await db.ref(`${GROUPS_PATH}/${sanitizeKey(groupId)}`).get();
  const val = snap.val() as StoredGroupRecord | null;
  if (!val) {
    throw new ChatServiceError('Grup tidak ditemukan.', 404);
  }
  return val;
}

function hydrateGroupMessage(msg: StoredGroupMessage): GroupMessageDto {
  try {
    const plaintext = decryptServerMessage(msg.ciphertext, msg.iv, msg.groupId);
    return { ...msg, decryptedText: plaintext };
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error, messageId: msg.id, groupId: msg.groupId },
      'Failed to decrypt group message'
    );
    return { ...msg, decryptedText: '[Gagal mendekripsi pesan grup]' };
  }
}

async function buildUserLookupMap() {
  const allUsers = await getAllEligibleUsers();
  const map = new Map<
    string,
    {
      id: string;
      name: string;
      username: string | null;
      email: string | null;
      role: string;
      avatarUrl: string | null;
    }
  >();
  for (const u of allUsers) {
    map.set(u.id, u);
  }
  return map;
}

function buildGroupDto(
  group: StoredGroupRecord,
  currentUserId: string,
  userMap: Map<
    string,
    {
      id: string;
      name: string;
      username: string | null;
      email: string | null;
      role: string;
      avatarUrl: string | null;
    }
  >
): GroupDto {
  const rawMembers = Object.values(group.members || {});
  const members: GroupMemberDto[] = [];
  let onlineCount = 0;
  let adminCount = 0;

  for (const m of rawMembers) {
    const profile = userMap.get(m.userId);
    const online = isUserOnlineNow(m.userId);
    if (online) onlineCount++;
    if (isGroupAdminRole(m.role)) adminCount++;

    members.push({
      userId: m.userId,
      name: profile?.name || m.userId,
      username: profile?.username ?? null,
      email: profile?.email ?? null,
      appRole: profile?.role || 'operator',
      avatarUrl: profile?.avatarUrl ?? null,
      role: m.role,
      online,
      joinedAt: m.joinedAt,
      addedBy: m.addedBy,
    });
  }

  const roleWeight = (r: GroupMemberRole) => (r === 'owner' ? 0 : r === 'admin' ? 1 : 2);
  members.sort((a, b) => {
    if (roleWeight(a.role) !== roleWeight(b.role)) return roleWeight(a.role) - roleWeight(b.role);
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const me = getMemberRecord(group, currentUserId);
  const myRole: GroupMemberRole = me?.role || 'member';

  return {
    id: group.id,
    name: group.name,
    description: group.description ?? null,
    createdBy: group.createdBy,
    myRole,
    isAdmin: isGroupAdminRole(myRole),
    isOwner: myRole === 'owner',
    memberCount: members.length,
    adminCount,
    onlineCount,
    members,
    lastMessageAt: group.lastMessageAt ?? null,
    lastSenderId: group.lastSenderId ?? null,
    lastSenderName: group.lastSenderName ?? null,
    unreadCount: group.unread?.[sanitizeKey(currentUserId)] ?? 0,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}

async function notifyGroupMembers(
  group: StoredGroupRecord,
  event: 'group.created' | 'group.updated',
  targetUserIds?: string[]
): Promise<void> {
  const userMap = await buildUserLookupMap();
  const recipients = targetUserIds ?? getGroupMemberIds(group);
  for (const uid of recipients) {
    const dto = buildGroupDto(group, uid, userMap);
    sendEventToUser(uid, event, dto);
  }
}

async function postSystemGroupMessage(
  group: StoredGroupRecord,
  actorId: string,
  actorName: string,
  text: string
): Promise<GroupMessageDto> {
  const db = requireDb();
  const now = Date.now();
  const id = generateGroupMessageId();
  const encrypted = encryptServerMessage(text, group.id);

  const record: StoredGroupMessage = {
    id,
    groupId: group.id,
    senderId: actorId,
    senderName: actorName,
    type: 'system',
    encryptionMode: 'server_aes',
    algorithm: 'AES-256-GCM',
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    createdAt: now,
  };

  await db.ref().update({
    [`${GROUP_MESSAGES_PATH}/${group.id}/${id}`]: record,
    [`${GROUPS_PATH}/${group.id}/lastMessageAt`]: now,
    [`${GROUPS_PATH}/${group.id}/lastSenderId`]: actorId,
    [`${GROUPS_PATH}/${group.id}/lastSenderName`]: actorName,
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  });

  group.lastMessageAt = now;
  group.lastSenderId = actorId;
  group.lastSenderName = actorName;
  group.updatedAt = now;

  const dto = hydrateGroupMessage(record);
  for (const uid of getGroupMemberIds(group)) {
    sendEventToUser(uid, 'group.message.new', dto);
  }
  return dto;
}

export async function listUserGroups(currentUserId: string): Promise<GroupDto[]> {
  const db = requireDb();
  const [groupsSnap, userMap] = await Promise.all([db.ref(GROUPS_PATH).get(), buildUserLookupMap()]);

  const result: GroupDto[] = [];
  groupsSnap.forEach((child) => {
    const val = child.val() as StoredGroupRecord | null;
    if (!val) return;
    if (!getMemberRecord(val, currentUserId)) return;
    result.push(buildGroupDto(val, currentUserId, userMap));
  });

  result.sort((a, b) => {
    if (a.unreadCount > 0 && b.unreadCount === 0) return -1;
    if (b.unreadCount > 0 && a.unreadCount === 0) return 1;
    const tsA = a.lastMessageAt ?? a.createdAt;
    const tsB = b.lastMessageAt ?? b.createdAt;
    return tsB - tsA;
  });

  return result;
}

export async function getGroupDetails(groupId: string, currentUserId: string): Promise<GroupDto> {
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);
  if (!getMemberRecord(group, currentUserId)) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  return buildGroupDto(group, currentUserId, userMap);
}

export async function createGroup(
  creatorId: string,
  input: {
    name: string;
    description?: string | null;
    memberIds?: string[];
  }
): Promise<GroupDto> {
  const db = requireDb();
  const userMap = await buildUserLookupMap();
  const creator = userMap.get(creatorId);
  if (!creator) {
    throw new ChatServiceError('Akun pembuat grup tidak valid.', 403);
  }

  const now = Date.now();
  const groupId = generateGroupId();
  const members: Record<string, StoredGroupMember> = {
    [sanitizeKey(creatorId)]: {
      userId: creatorId,
      role: 'owner',
      joinedAt: now,
      addedBy: creatorId,
    },
  };

  const addedNames: string[] = [];
  const requestedIds = Array.from(new Set(input.memberIds || []));
  const allowedPeerIds =
    requestedIds.length > 0 ? await getAllowedPeerIdsForUser(creatorId) : new Set<string>();
  for (const uid of requestedIds) {
    if (uid === creatorId) continue;
    if (!allowedPeerIds.has(uid)) continue;
    const targetUser = userMap.get(uid);
    if (!targetUser) continue;
    members[sanitizeKey(uid)] = {
      userId: uid,
      role: 'member',
      joinedAt: now,
      addedBy: creatorId,
    };
    addedNames.push(targetUser.name);
  }

  const record: StoredGroupRecord = {
    id: groupId,
    name: input.name.trim(),
    description: input.description?.trim() || null,
    createdBy: creatorId,
    members,
    lastMessageAt: now,
    lastSenderId: creatorId,
    lastSenderName: creator.name,
    unread: {},
    createdAt: now,
    updatedAt: now,
  };

  await db.ref(`${GROUPS_PATH}/${groupId}`).set(record);

  const sysText =
    addedNames.length > 0
      ? `${creator.name} membuat grup "${record.name}" dan menambahkan ${addedNames.join(', ')}`
      : `${creator.name} membuat grup "${record.name}"`;

  await postSystemGroupMessage(record, creatorId, creator.name, sysText);
  await notifyGroupMembers(record, 'group.created');

  logger.info(
    { groupId, createdBy: creatorId, memberCount: Object.keys(members).length },
    'Internal chat group created'
  );

  return buildGroupDto(record, creatorId, userMap);
}

export async function updateGroupInfo(
  groupId: string,
  actorId: string,
  input: { name?: string; description?: string | null }
): Promise<GroupDto> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);
  const actorMember = getMemberRecord(group, actorId);
  if (!actorMember) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  if (!isGroupAdminRole(actorMember.role)) {
    throw new ChatServiceError('Hanya admin grup yang dapat mengubah info grup.', 403);
  }

  const nextName = input.name !== undefined ? input.name.trim() : group.name;
  const nextDesc =
    input.description !== undefined ? (input.description?.trim() || null) : group.description;
  const now = Date.now();

  const nameChanged = nextName !== group.name;
  group.name = nextName;
  group.description = nextDesc;
  group.updatedAt = now;

  await db.ref(`${GROUPS_PATH}/${group.id}`).update({
    name: nextName,
    description: nextDesc,
    updatedAt: now,
  });

  const actorName = userMap.get(actorId)?.name || actorId;
  if (nameChanged) {
    await postSystemGroupMessage(group, actorId, actorName, `${actorName} mengubah nama grup menjadi "${nextName}"`);
  }

  await notifyGroupMembers(group, 'group.updated');
  return buildGroupDto(group, actorId, userMap);
}

export async function addGroupMembers(
  groupId: string,
  actorId: string,
  memberIds: string[]
): Promise<{ group: GroupDto; addedUserIds: string[] }> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);

  const actorMember = getMemberRecord(group, actorId);
  if (!actorMember) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  if (!isGroupAdminRole(actorMember.role)) {
    throw new ChatServiceError('Hanya admin grup yang dapat menambahkan anggota.', 403);
  }

  const now = Date.now();
  const updates: Record<string, unknown> = {
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  };

  const addedUserIds: string[] = [];
  const addedNames: string[] = [];
  const allowedPeerIds = await getAllowedPeerIdsForUser(actorId);

  for (const uid of Array.from(new Set(memberIds))) {
    if (getMemberRecord(group, uid)) continue;
    if (!allowedPeerIds.has(uid)) continue;
    const targetUser = userMap.get(uid);
    if (!targetUser) continue;

    const memberRecord: StoredGroupMember = {
      userId: uid,
      role: 'member',
      joinedAt: now,
      addedBy: actorId,
    };
    const key = sanitizeKey(uid);
    group.members[key] = memberRecord;
    updates[`${GROUPS_PATH}/${group.id}/members/${key}`] = memberRecord;
    addedUserIds.push(uid);
    addedNames.push(targetUser.name);
  }

  if (addedUserIds.length === 0) {
    throw new ChatServiceError('Tidak ada anggota baru yang valid untuk ditambahkan.', 400);
  }

  group.updatedAt = now;
  await db.ref().update(updates);

  const actorName = userMap.get(actorId)?.name || actorId;
  await postSystemGroupMessage(
    group,
    actorId,
    actorName,
    `${actorName} menambahkan ${addedNames.join(', ')} ke grup`
  );

  // Notify newly added members with group.created, existing with group.updated
  const existingIds = getGroupMemberIds(group).filter((id) => !addedUserIds.includes(id));
  await notifyGroupMembers(group, 'group.created', addedUserIds);
  await notifyGroupMembers(group, 'group.updated', existingIds);

  return {
    group: buildGroupDto(group, actorId, userMap),
    addedUserIds,
  };
}

export async function updateGroupMemberRole(
  groupId: string,
  actorId: string,
  targetUserId: string,
  nextRole: 'admin' | 'member'
): Promise<GroupDto> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);

  const actorMember = getMemberRecord(group, actorId);
  if (!actorMember) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  if (!isGroupAdminRole(actorMember.role)) {
    throw new ChatServiceError('Hanya admin grup yang dapat mengatur role admin.', 403);
  }

  const targetMember = getMemberRecord(group, targetUserId);
  if (!targetMember) {
    throw new ChatServiceError('User tersebut bukan anggota grup ini.', 404);
  }

  if (targetMember.role === 'owner') {
    throw new ChatServiceError('Role pemilik (Owner) grup tidak dapat diubah.', 400);
  }

  if (targetMember.role === nextRole) {
    return buildGroupDto(group, actorId, userMap);
  }

  // Only owner can demote another admin (unless admin is demoting themselves)
  if (
    targetMember.role === 'admin' &&
    nextRole === 'member' &&
    actorMember.role !== 'owner' &&
    actorId !== targetUserId
  ) {
    throw new ChatServiceError('Hanya Owner grup yang dapat mencabut status Admin milik admin lain.', 403);
  }

  const now = Date.now();
  targetMember.role = nextRole;
  group.updatedAt = now;

  await db.ref().update({
    [`${GROUPS_PATH}/${group.id}/members/${sanitizeKey(targetUserId)}/role`]: nextRole,
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  });

  const actorName = userMap.get(actorId)?.name || actorId;
  const targetName = userMap.get(targetUserId)?.name || targetUserId;
  const sysText =
    nextRole === 'admin'
      ? `${actorName} menjadikan ${targetName} sebagai Admin grup`
      : `${actorName} mencabut status Admin dari ${targetName}`;

  await postSystemGroupMessage(group, actorId, actorName, sysText);
  await notifyGroupMembers(group, 'group.updated');

  return buildGroupDto(group, actorId, userMap);
}

export async function removeGroupMember(
  groupId: string,
  actorId: string,
  targetUserId: string
): Promise<GroupDto> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);

  const actorMember = getMemberRecord(group, actorId);
  if (!actorMember) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  if (!isGroupAdminRole(actorMember.role)) {
    throw new ChatServiceError('Hanya admin grup yang dapat mengeluarkan anggota.', 403);
  }

  const targetMember = getMemberRecord(group, targetUserId);
  if (!targetMember) {
    throw new ChatServiceError('User tersebut bukan anggota grup ini.', 404);
  }

  if (targetMember.role === 'owner') {
    throw new ChatServiceError('Pemilik (Owner) grup tidak dapat dikeluarkan.', 400);
  }

  if (targetMember.role === 'admin' && actorMember.role !== 'owner') {
    throw new ChatServiceError('Hanya Owner grup yang dapat mengeluarkan Admin lain.', 403);
  }

  const now = Date.now();
  const targetKey = sanitizeKey(targetUserId);
  delete group.members[targetKey];
  group.updatedAt = now;

  await db.ref().update({
    [`${GROUPS_PATH}/${group.id}/members/${targetKey}`]: null,
    [`${GROUPS_PATH}/${group.id}/unread/${targetKey}`]: null,
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  });

  sendEventToUser(targetUserId, 'group.removed', { groupId: group.id, reason: 'removed' });

  const actorName = userMap.get(actorId)?.name || actorId;
  const targetName = userMap.get(targetUserId)?.name || targetUserId;
  await postSystemGroupMessage(group, actorId, actorName, `${actorName} mengeluarkan ${targetName} dari grup`);
  await notifyGroupMembers(group, 'group.updated');

  return buildGroupDto(group, actorId, userMap);
}

export async function leaveGroup(
  groupId: string,
  userId: string
): Promise<{ deleted: boolean; newOwnerId: string | null }> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);
  const me = getMemberRecord(group, userId);
  if (!me) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }

  const myKey = sanitizeKey(userId);
  const remaining = Object.values(group.members).filter((m) => m.userId !== userId);

  if (remaining.length === 0) {
    await db.ref().update({
      [`${GROUPS_PATH}/${group.id}`]: null,
      [`${GROUP_MESSAGES_PATH}/${group.id}`]: null,
    });
    sendEventToUser(userId, 'group.removed', { groupId: group.id, reason: 'deleted' });
    return { deleted: true, newOwnerId: null };
  }

  const now = Date.now();
  const updates: Record<string, unknown> = {
    [`${GROUPS_PATH}/${group.id}/members/${myKey}`]: null,
    [`${GROUPS_PATH}/${group.id}/unread/${myKey}`]: null,
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  };

  delete group.members[myKey];
  let newOwnerId: string | null = null;

  if (me.role === 'owner') {
    // Transfer ownership to oldest admin, or oldest member if no admins remain
    const admins = remaining.filter((m) => m.role === 'admin').sort((a, b) => a.joinedAt - b.joinedAt);
    const nextOwner =
      admins[0] || remaining.sort((a, b) => a.joinedAt - b.joinedAt)[0];
    if (nextOwner) {
      newOwnerId = nextOwner.userId;
      const nextKey = sanitizeKey(nextOwner.userId);
      group.members[nextKey].role = 'owner';
      updates[`${GROUPS_PATH}/${group.id}/members/${nextKey}/role`] = 'owner';
    }
  }

  group.updatedAt = now;
  await db.ref().update(updates);

  sendEventToUser(userId, 'group.removed', { groupId: group.id, reason: 'left' });

  const myName = userMap.get(userId)?.name || userId;
  const sysText = newOwnerId
    ? `${myName} keluar dari grup. ${userMap.get(newOwnerId)?.name || newOwnerId} sekarang menjadi Owner grup`
    : `${myName} keluar dari grup`;

  await postSystemGroupMessage(group, userId, myName, sysText);
  await notifyGroupMembers(group, 'group.updated');

  return { deleted: false, newOwnerId };
}

export async function deleteGroup(groupId: string, actorId: string): Promise<void> {
  const db = requireDb();
  const group = await getRawGroupOrThrow(groupId);
  const actorMember = getMemberRecord(group, actorId);
  if (!actorMember || actorMember.role !== 'owner') {
    throw new ChatServiceError('Hanya pemilik (Owner) grup yang dapat menghapus grup.', 403);
  }

  const memberIds = getGroupMemberIds(group);
  await db.ref().update({
    [`${GROUPS_PATH}/${group.id}`]: null,
    [`${GROUP_MESSAGES_PATH}/${group.id}`]: null,
  });

  for (const uid of memberIds) {
    sendEventToUser(uid, 'group.removed', { groupId: group.id, reason: 'deleted' });
  }
}

export async function getGroupMessages(
  groupId: string,
  currentUserId: string,
  limit = 120
): Promise<{ groupId: string; messages: GroupMessageDto[] }> {
  const db = requireDb();
  const group = await getRawGroupOrThrow(groupId);
  if (!getMemberRecord(group, currentUserId)) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }

  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const snap = await db
    .ref(`${GROUP_MESSAGES_PATH}/${group.id}`)
    .orderByKey()
    .limitToLast(safeLimit)
    .get();

  const items: GroupMessageDto[] = [];
  snap.forEach((child) => {
    const val = child.val() as StoredGroupMessage | null;
    if (!val) return;
    items.push(hydrateGroupMessage(val));
  });

  items.sort((a, b) => a.createdAt - b.createdAt);
  return { groupId: group.id, messages: items };
}

export async function sendGroupMessage(
  groupId: string,
  senderId: string,
  plaintext: string
): Promise<GroupMessageDto> {
  const db = requireDb();
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);
  if (!getMemberRecord(group, senderId)) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }

  const text = plaintext.trim();
  if (!text) {
    throw new ChatServiceError('Isi pesan tidak boleh kosong.', 400);
  }
  if (text.length > 4000) {
    throw new ChatServiceError('Pesan maksimal 4000 karakter.', 400);
  }

  const senderName = userMap.get(senderId)?.name || senderId;
  const now = Date.now();
  const id = generateGroupMessageId();
  const encrypted = encryptServerMessage(text, group.id);

  const record: StoredGroupMessage = {
    id,
    groupId: group.id,
    senderId,
    senderName,
    type: 'text',
    encryptionMode: 'server_aes',
    algorithm: 'AES-256-GCM',
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    createdAt: now,
  };

  const updates: Record<string, unknown> = {
    [`${GROUP_MESSAGES_PATH}/${group.id}/${id}`]: record,
    [`${GROUPS_PATH}/${group.id}/lastMessageAt`]: now,
    [`${GROUPS_PATH}/${group.id}/lastSenderId`]: senderId,
    [`${GROUPS_PATH}/${group.id}/lastSenderName`]: senderName,
    [`${GROUPS_PATH}/${group.id}/updatedAt`]: now,
  };

  const memberIds = getGroupMemberIds(group);
  for (const uid of memberIds) {
    if (uid === senderId) continue;
    const key = sanitizeKey(uid);
    const nextUnread = (group.unread?.[key] ?? 0) + 1;
    updates[`${GROUPS_PATH}/${group.id}/unread/${key}`] = nextUnread;
  }

  await db.ref().update(updates);

  const dto = hydrateGroupMessage(record);
  for (const uid of memberIds) {
    sendEventToUser(uid, 'group.message.new', dto);
  }

  return dto;
}

export async function markGroupRead(groupId: string, userId: string): Promise<void> {
  const db = requireDb();
  const group = await getRawGroupOrThrow(groupId);
  if (!getMemberRecord(group, userId)) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }
  await db.ref(`${GROUPS_PATH}/${group.id}/unread/${sanitizeKey(userId)}`).set(0);
}

export async function emitGroupTyping(
  groupId: string,
  senderId: string,
  isTyping: boolean
): Promise<void> {
  const [group, userMap] = await Promise.all([getRawGroupOrThrow(groupId), buildUserLookupMap()]);
  if (!getMemberRecord(group, senderId)) {
    throw new ChatServiceError('Anda bukan anggota grup ini.', 403);
  }

  const senderName = userMap.get(senderId)?.name || senderId;
  for (const uid of getGroupMemberIds(group)) {
    if (uid === senderId) continue;
    sendEventToUser(uid, 'group.typing.update', {
      groupId: group.id,
      senderId,
      senderName,
      isTyping,
      timestamp: Date.now(),
    });
  }
}
