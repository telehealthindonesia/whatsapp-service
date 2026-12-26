import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { logger } from '../utils/logger.js';
import { whatsAppCore } from '../core/baileys.js';
import { resolveReadySessionKeyForUser } from './waSessionService.js';
import { assertCanCreateContactGroup, assertCanCreateContacts } from './quotaService.js';
import {
  ContactServiceError,
  createContact,
  generateContactId,
  listContacts,
  userContactsPath,
  verifyContactsOnWhatsApp,
  type ContactRecord,
  type CreateContactInput,
  type VerifyWhatsAppContactsSummary,
} from './contactService.js';

export interface ContactGroupRecord {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  color: string;
  created_at: string;
  updated_at: string;
}

export interface ContactGroupSummary extends ContactGroupRecord {
  member_count: number;
  member_ids: string[];
}

export interface ContactGroupDetail extends ContactGroupSummary {
  members: ContactRecord[];
}

export interface CreateContactGroupInput {
  name: string;
  description?: string | null;
  color?: string | null;
  contactIds?: string[];
}

export interface UpdateContactGroupInput {
  name?: string;
  description?: string | null;
  color?: string | null;
}

export interface AddMembersResult {
  added: number;
  alreadyMembers: number;
  notFound: string[];
  group: ContactGroupDetail;
}

export interface RemoveMembersResult {
  removed: number;
  group: ContactGroupDetail;
}

export interface CreateContactInGroupInput extends Omit<CreateContactInput, 'groupIds'> {
  groupIds?: string[];
  attachIfExists?: boolean;
}

export interface CreateContactInGroupResult {
  contact: ContactRecord;
  created: boolean;
  attached: boolean;
  group: ContactGroupDetail;
}

export interface ImportWhatsAppGroupInput {
  waGroupJid: string;
  targetGroupId?: string | null;
  newGroupName?: string | null;
  color?: string | null;
}

export interface ImportWhatsAppGroupResult {
  waGroupSubject: string;
  totalParticipants: number;
  createdContacts: number;
  attachedContacts: number;
  alreadyMembers: number;
  skippedInvalid: number;
  group: ContactGroupDetail;
}

export class ContactGroupServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'ContactGroupServiceError';
  }
}

const CONTACT_GROUPS_ROOT_PATH = 'whatsapp/contact_groups';
const DEFAULT_GROUP_COLOR = '#25d366';
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new ContactGroupServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Manajemen grup contact memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function sanitizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function userGroupsPath(userId: string): string {
  return `${CONTACT_GROUPS_ROOT_PATH}/${sanitizeKey(userId)}`;
}

function generateGroupId(): string {
  return `cgrp_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeDescription(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : null;
}

function normalizeColor(raw?: string | null): string {
  if (!raw) return DEFAULT_GROUP_COLOR;
  const trimmed = raw.trim();
  if (!HEX_COLOR_REGEX.test(trimmed)) {
    throw new ContactGroupServiceError(
      'Format warna grup tidak valid (gunakan hex 6 digit, contoh: #25d366).',
      400
    );
  }
  return trimmed.toLowerCase();
}

function normalizeStoredGroup(
  id: string,
  userId: string,
  val: Partial<ContactGroupRecord>
): ContactGroupRecord {
  return {
    id: val.id || id,
    user_id: val.user_id || userId,
    name: val.name || 'Unnamed Group',
    description: val.description ?? null,
    color: val.color && HEX_COLOR_REGEX.test(val.color) ? val.color : DEFAULT_GROUP_COLOR,
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || new Date(0).toISOString(),
  };
}

async function fetchRawUserGroups(userId: string): Promise<ContactGroupRecord[]> {
  const db = requireDb();
  const snapshot = await db.ref(userGroupsPath(userId)).get();
  const groups: ContactGroupRecord[] = [];
  snapshot.forEach((child) => {
    const val = child.val() as Partial<ContactGroupRecord> | null;
    if (!val || !child.key) return;
    groups.push(normalizeStoredGroup(child.key, userId, val));
  });
  return groups;
}

export async function validateUserGroupIds(
  userId: string,
  groupIds?: string[] | null
): Promise<string[]> {
  if (!groupIds || groupIds.length === 0) return [];
  const unique = Array.from(
    new Set(groupIds.map((id) => String(id).trim()).filter(Boolean))
  );
  if (unique.length === 0) return [];

  const userGroups = await fetchRawUserGroups(userId);
  const validIds = new Set(userGroups.map((g) => g.id));
  const invalid = unique.filter((id) => !validIds.has(id));
  if (invalid.length > 0) {
    throw new ContactGroupServiceError(
      `Grup contact tidak ditemukan: ${invalid.join(', ')}`,
      400
    );
  }
  return unique;
}

export async function listContactGroups(
  userId: string,
  search?: string
): Promise<ContactGroupSummary[]> {
  const [groups, contacts] = await Promise.all([
    fetchRawUserGroups(userId),
    listContacts(userId),
  ]);

  const membersByGroup = new Map<string, string[]>();
  for (const c of contacts) {
    for (const gid of c.group_ids) {
      const list = membersByGroup.get(gid);
      if (list) {
        list.push(c.id);
      } else {
        membersByGroup.set(gid, [c.id]);
      }
    }
  }

  const q = search?.trim().toLowerCase() || '';
  const summaries: ContactGroupSummary[] = [];

  for (const g of groups) {
    if (q) {
      const hay = `${g.name} ${g.description || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const memberIds = membersByGroup.get(g.id) || [];
    summaries.push({
      ...g,
      member_count: memberIds.length,
      member_ids: memberIds,
    });
  }

  summaries.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  return summaries;
}

export async function getContactGroupById(
  userId: string,
  groupId: string
): Promise<ContactGroupDetail> {
  const db = requireDb();
  const [groupSnap, contacts] = await Promise.all([
    db.ref(`${userGroupsPath(userId)}/${groupId}`).get(),
    listContacts(userId),
  ]);

  const val = groupSnap.val() as Partial<ContactGroupRecord> | null;
  if (!val) {
    throw new ContactGroupServiceError('Grup contact tidak ditemukan.', 404);
  }

  const group = normalizeStoredGroup(groupId, userId, val);
  const members = contacts.filter((c) => c.group_ids.includes(group.id));

  return {
    ...group,
    member_count: members.length,
    member_ids: members.map((m) => m.id),
    members,
  };
}

export async function createContactGroup(
  userId: string,
  input: CreateContactGroupInput
): Promise<ContactGroupDetail> {
  const db = requireDb();
  const name = input.name.trim();
  if (!name) {
    throw new ContactGroupServiceError('Nama grup wajib diisi.', 400);
  }

  const existingGroups = await fetchRawUserGroups(userId);
  if (existingGroups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
    throw new ContactGroupServiceError(`Grup contact "${name}" sudah ada.`, 409);
  }

  await assertCanCreateContactGroup(userId, existingGroups.length, 1);

  const id = generateGroupId();
  const nowIso = new Date().toISOString();
  const record: ContactGroupRecord = {
    id,
    user_id: userId,
    name: name.slice(0, 80),
    description: normalizeDescription(input.description),
    color: normalizeColor(input.color),
    created_at: nowIso,
    updated_at: nowIso,
  };

  await db.ref(`${userGroupsPath(userId)}/${id}`).set(record);

  if (Array.isArray(input.contactIds) && input.contactIds.length > 0) {
    await addMembersToGroup(userId, id, input.contactIds);
  }

  logger.info({ userId, groupId: id, name: record.name }, 'Contact group created');
  return getContactGroupById(userId, id);
}

export async function updateContactGroup(
  userId: string,
  groupId: string,
  input: UpdateContactGroupInput
): Promise<ContactGroupDetail> {
  const db = requireDb();
  const current = await getContactGroupById(userId, groupId);

  const nextName = input.name !== undefined ? input.name.trim().slice(0, 80) : current.name;
  if (!nextName) {
    throw new ContactGroupServiceError('Nama grup tidak boleh kosong.', 400);
  }

  if (nextName.toLowerCase() !== current.name.toLowerCase()) {
    const existingGroups = await fetchRawUserGroups(userId);
    if (
      existingGroups.some(
        (g) => g.id !== groupId && g.name.toLowerCase() === nextName.toLowerCase()
      )
    ) {
      throw new ContactGroupServiceError(`Grup contact "${nextName}" sudah ada.`, 409);
    }
  }

  const updated: ContactGroupRecord = {
    id: current.id,
    user_id: current.user_id,
    name: nextName,
    description:
      input.description !== undefined ? normalizeDescription(input.description) : current.description,
    color: input.color !== undefined ? normalizeColor(input.color) : current.color,
    created_at: current.created_at,
    updated_at: new Date().toISOString(),
  };

  await db.ref(`${userGroupsPath(userId)}/${groupId}`).set(updated);
  logger.info({ userId, groupId, name: nextName }, 'Contact group updated');
  return getContactGroupById(userId, groupId);
}

export async function deleteContactGroup(
  userId: string,
  groupId: string
): Promise<{ detachedContacts: number }> {
  const db = requireDb();
  const detail = await getContactGroupById(userId, groupId);

  const nowIso = new Date().toISOString();
  const contactsBase = userContactsPath(userId);
  const updates: Record<string, unknown> = {
    [`${userGroupsPath(userId)}/${groupId}`]: null,
  };

  for (const member of detail.members) {
    const nextGroupIds = member.group_ids.filter((gid) => gid !== groupId);
    updates[`${contactsBase}/${member.id}/group_ids`] = nextGroupIds;
    updates[`${contactsBase}/${member.id}/updated_at`] = nowIso;
  }

  await db.ref().update(updates);
  logger.info(
    { userId, groupId, detachedContacts: detail.members.length },
    'Contact group deleted'
  );
  return { detachedContacts: detail.members.length };
}

export async function addMembersToGroup(
  userId: string,
  groupId: string,
  contactIds: string[]
): Promise<AddMembersResult> {
  const db = requireDb();
  const detail = await getContactGroupById(userId, groupId);

  const uniqueIds = Array.from(
    new Set(contactIds.map((id) => String(id).trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new ContactGroupServiceError('Minimal satu contact harus dipilih.', 400);
  }

  const allContacts = await listContacts(userId);
  const contactById = new Map(allContacts.map((c) => [c.id, c]));

  const nowIso = new Date().toISOString();
  const contactsBase = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  let added = 0;
  let alreadyMembers = 0;
  const notFound: string[] = [];

  for (const cid of uniqueIds) {
    const contact = contactById.get(cid);
    if (!contact) {
      notFound.push(cid);
      continue;
    }
    if (contact.group_ids.includes(groupId)) {
      alreadyMembers++;
      continue;
    }
    const nextGroupIds = [...contact.group_ids, groupId];
    updates[`${contactsBase}/${cid}/group_ids`] = nextGroupIds;
    updates[`${contactsBase}/${cid}/updated_at`] = nowIso;
    added++;
  }

  if (added > 0) {
    updates[`${userGroupsPath(userId)}/${groupId}/updated_at`] = nowIso;
    await db.ref().update(updates);
  }

  logger.info(
    { userId, groupId, added, alreadyMembers, notFoundCount: notFound.length },
    'Members added to contact group'
  );

  const refreshed = added > 0 ? await getContactGroupById(userId, groupId) : detail;
  return {
    added,
    alreadyMembers,
    notFound,
    group: refreshed,
  };
}

export async function removeMembersFromGroup(
  userId: string,
  groupId: string,
  contactIds: string[]
): Promise<RemoveMembersResult> {
  const db = requireDb();
  const detail = await getContactGroupById(userId, groupId);

  const uniqueIds = Array.from(
    new Set(contactIds.map((id) => String(id).trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new ContactGroupServiceError('Minimal satu contact harus dipilih.', 400);
  }

  const memberById = new Map(detail.members.map((m) => [m.id, m]));
  const nowIso = new Date().toISOString();
  const contactsBase = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  let removed = 0;

  for (const cid of uniqueIds) {
    const member = memberById.get(cid);
    if (!member) continue;
    const nextGroupIds = member.group_ids.filter((gid) => gid !== groupId);
    updates[`${contactsBase}/${cid}/group_ids`] = nextGroupIds;
    updates[`${contactsBase}/${cid}/updated_at`] = nowIso;
    removed++;
  }

  if (removed > 0) {
    updates[`${userGroupsPath(userId)}/${groupId}/updated_at`] = nowIso;
    await db.ref().update(updates);
  }

  logger.info({ userId, groupId, removed }, 'Members removed from contact group');

  const refreshed = removed > 0 ? await getContactGroupById(userId, groupId) : detail;
  return {
    removed,
    group: refreshed,
  };
}

export async function createContactInGroup(
  userId: string,
  groupId: string,
  input: CreateContactInGroupInput
): Promise<CreateContactInGroupResult> {
  await getContactGroupById(userId, groupId);

  const mergedGroupIds = Array.from(new Set([...(input.groupIds || []), groupId]));

  try {
    const contact = await createContact(userId, {
      name: input.name,
      phone: input.phone,
      email: input.email,
      company: input.company,
      city: input.city,
      notes: input.notes,
      tags: input.tags,
      is_unsubscribed: input.is_unsubscribed,
      groupIds: mergedGroupIds,
    });

    const db = requireDb();
    await db.ref(`${userGroupsPath(userId)}/${groupId}/updated_at`).set(new Date().toISOString());

    const group = await getContactGroupById(userId, groupId);
    return {
      contact,
      created: true,
      attached: true,
      group,
    };
  } catch (err) {
    if (
      input.attachIfExists &&
      err instanceof ContactServiceError &&
      err.statusCode === 409
    ) {
      const allContacts = await listContacts(userId);
      const { cleanPhoneNumber } = await import('../utils/phone.js');
      const normalizedPhone = cleanPhoneNumber(input.phone);
      const existing = allContacts.find((c) => c.phone === normalizedPhone);
      if (existing) {
        const res = await addMembersToGroup(userId, groupId, [existing.id]);
        const updatedContact =
          res.group.members.find((m) => m.id === existing.id) || existing;
        return {
          contact: updatedContact,
          created: false,
          attached: res.added > 0,
          group: res.group,
        };
      }
    }
    throw err;
  }
}

export async function verifyGroupMembersOnWhatsApp(
  userId: string,
  groupId: string
): Promise<VerifyWhatsAppContactsSummary & { group: ContactGroupDetail }> {
  const detail = await getContactGroupById(userId, groupId);
  if (detail.members.length === 0) {
    return {
      total: 0,
      verified: 0,
      invalid: 0,
      notFound: [],
      group: detail,
    };
  }

  const summary = await verifyContactsOnWhatsApp(
    userId,
    detail.members.map((m) => m.id)
  );
  const refreshed = await getContactGroupById(userId, groupId);
  return {
    ...summary,
    group: refreshed,
  };
}

export async function listUserWhatsAppGroups(
  userId: string,
  sessionId?: string | null
): Promise<
  Array<{
    jid: string;
    subject: string;
    size: number;
    validPhoneCount: number;
  }>
> {
  const { sessionKey } = await resolveReadySessionKeyForUser(userId, sessionId);
  if (!whatsAppCore.isReady(sessionKey)) {
    throw new ContactGroupServiceError(
      'WhatsApp milik akun Anda belum terhubung/dipairing. Pairing terlebih dahulu untuk mengambil daftar grup WhatsApp.',
      403
    );
  }
  const waGroups = await whatsAppCore.fetchWhatsAppGroups(sessionKey);
  return waGroups.map((g) => ({
    jid: g.jid,
    subject: g.subject,
    size: g.size,
    validPhoneCount: g.participants.filter((p) => Boolean(p.phone)).length,
  }));
}

export async function importWhatsAppGroupMembers(
  userId: string,
  input: ImportWhatsAppGroupInput & { sessionId?: string | null }
): Promise<ImportWhatsAppGroupResult> {
  const db = requireDb();
  const { sessionKey } = await resolveReadySessionKeyForUser(userId, input.sessionId);
  if (!whatsAppCore.isReady(sessionKey)) {
    throw new ContactGroupServiceError(
      'WhatsApp milik akun Anda belum terhubung/dipairing. Pairing terlebih dahulu untuk mengimpor grup WhatsApp.',
      403
    );
  }

  const waGroups = await whatsAppCore.fetchWhatsAppGroups(sessionKey);
  const waGroup = waGroups.find((g) => g.jid === input.waGroupJid);
  if (!waGroup) {
    throw new ContactGroupServiceError('Grup WhatsApp tidak ditemukan pada sesi Anda.', 404);
  }

  // Tentukan target Contact Group (pakai yang ada atau buat baru)
  let targetGroupId: string;
  if (input.targetGroupId) {
    const existingGroup = await getContactGroupById(userId, input.targetGroupId);
    targetGroupId = existingGroup.id;
  } else {
    const desiredName = (input.newGroupName?.trim() || waGroup.subject || 'Grup WA').slice(0, 80);
    const existingGroups = await fetchRawUserGroups(userId);
    const matched = existingGroups.find((g) => g.name.toLowerCase() === desiredName.toLowerCase());
    if (matched) {
      targetGroupId = matched.id;
    } else {
      const created = await createContactGroup(userId, {
        name: desiredName,
        description: `Diimpor dari Grup WhatsApp: ${waGroup.subject}`,
        color: input.color || '#25d366',
      });
      targetGroupId = created.id;
    }
  }

  const existingContacts = await listContacts(userId);
  const contactByPhone = new Map(existingContacts.map((c) => [c.phone, c]));
  const seenPhones = new Set<string>();

  const nowIso = new Date().toISOString();
  const contactsBase = userContactsPath(userId);
  const updates: Record<string, unknown> = {};

  let createdContacts = 0;
  let attachedContacts = 0;
  let alreadyMembers = 0;
  let skippedInvalid = 0;

  for (const p of waGroup.participants) {
    if (!p.phone) {
      skippedInvalid++;
      continue;
    }
    if (seenPhones.has(p.phone)) continue;
    seenPhones.add(p.phone);

    const existing = contactByPhone.get(p.phone);
    if (existing) {
      if (existing.group_ids.includes(targetGroupId)) {
        alreadyMembers++;
      } else {
        const nextGroupIds = [...existing.group_ids, targetGroupId];
        updates[`${contactsBase}/${existing.id}/group_ids`] = nextGroupIds;
        updates[`${contactsBase}/${existing.id}/wa_verified`] = true;
        updates[`${contactsBase}/${existing.id}/wa_checked_at`] = nowIso;
        updates[`${contactsBase}/${existing.id}/updated_at`] = nowIso;
        attachedContacts++;
      }
    } else {
      const id = generateContactId();
      const record: ContactRecord = {
        id,
        user_id: userId,
        name: `WA ${p.phone}`,
        phone: p.phone,
        email: null,
        company: null,
        city: null,
        notes: `Diimpor dari grup WA: ${waGroup.subject}`,
        tags: ['wa-group'],
        group_ids: [targetGroupId],
        is_unsubscribed: false,
        wa_verified: true,
        wa_checked_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      };
      updates[`${contactsBase}/${id}`] = record;
      contactByPhone.set(p.phone, record);
      createdContacts++;
    }
  }

  if (createdContacts > 0) {
    await assertCanCreateContacts(userId, existingContacts.length, createdContacts);
  }

  if (Object.keys(updates).length > 0) {
    updates[`${userGroupsPath(userId)}/${targetGroupId}/updated_at`] = nowIso;
    await db.ref().update(updates);
  }

  const group = await getContactGroupById(userId, targetGroupId);
  logger.info(
    {
      userId,
      waGroupJid: waGroup.jid,
      targetGroupId,
      createdContacts,
      attachedContacts,
      alreadyMembers,
      skippedInvalid,
    },
    'Imported WhatsApp group members into contact group'
  );

  return {
    waGroupSubject: waGroup.subject,
    totalParticipants: waGroup.participants.length,
    createdContacts,
    attachedContacts,
    alreadyMembers,
    skippedInvalid,
    group,
  };
}
