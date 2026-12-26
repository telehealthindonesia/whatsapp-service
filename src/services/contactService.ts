import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { cleanPhoneNumber } from '../utils/phone.js';
import { logger } from '../utils/logger.js';
import { whatsAppCore } from '../core/baileys.js';
import { resolveReadySessionKeyForUser } from './waSessionService.js';
import { assertCanCreateContacts } from './quotaService.js';
import {
  createContactGroup,
  listContactGroups,
  validateUserGroupIds,
} from './contactGroupService.js';

export interface ContactRecord {
  id: string;
  user_id: string;
  name: string;
  phone: string;
  email: string | null;
  company: string | null;
  city: string | null;
  notes: string | null;
  tags: string[];
  group_ids: string[];
  is_unsubscribed: boolean;
  wa_verified: boolean | null;
  wa_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateContactInput {
  name: string;
  phone: string;
  email?: string | null;
  company?: string | null;
  city?: string | null;
  notes?: string | null;
  tags?: string[] | string | null;
  groupIds?: string[] | null;
  is_unsubscribed?: boolean;
}

export interface UpdateContactInput {
  name?: string;
  phone?: string;
  email?: string | null;
  company?: string | null;
  city?: string | null;
  notes?: string | null;
  tags?: string[] | string | null;
  groupIds?: string[] | null;
  is_unsubscribed?: boolean;
}

export interface CsvImportRowError {
  row: number;
  reason: string;
}

export interface CsvImportSummary {
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  groupsCreated: string[];
  errors: CsvImportRowError[];
}

export interface VerifyWhatsAppContactsSummary {
  total: number;
  verified: number;
  invalid: number;
  notFound: string[];
}

export type CsvDuplicateMode = 'update' | 'skip';

export class ContactServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'ContactServiceError';
  }
}

const CONTACTS_ROOT_PATH = 'whatsapp/contacts';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new ContactServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Manajemen kontak memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function sanitizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function userContactsPath(userId: string): string {
  return `${CONTACTS_ROOT_PATH}/${sanitizeKey(userId)}`;
}

export function generateContactId(): string {
  return `cnt_${crypto.randomBytes(8).toString('hex')}`;
}

export function normalizeContactPhone(rawPhone: string): string {
  const cleaned = cleanPhoneNumber(rawPhone);
  if (!cleaned || cleaned.length < 8 || cleaned.length > 16) {
    throw new ContactServiceError('Nomor WhatsApp tidak valid (harus 8-16 digit).', 400);
  }
  return cleaned;
}

function normalizeContactEmail(rawEmail?: string | null): string | null {
  if (rawEmail === undefined || rawEmail === null) return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed) return null;
  if (!EMAIL_REGEX.test(trimmed)) {
    throw new ContactServiceError(`Format email tidak valid: ${rawEmail}`, 400);
  }
  return trimmed;
}

function normalizeOptionalText(raw?: string | null, maxLen = 120): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

function normalizeContactTags(rawTags?: string[] | string | null): string[] {
  if (!rawTags) return [];
  const rawList = Array.isArray(rawTags) ? rawTags : rawTags.split(/[|,;]+/);

  const unique = new Set<string>();
  for (const item of rawList) {
    const cleaned = String(item).trim().toLowerCase().slice(0, 40);
    if (cleaned) unique.add(cleaned);
  }
  return Array.from(unique);
}

function normalizeContactGroupIds(rawGroupIds?: unknown): string[] {
  if (!rawGroupIds) return [];
  const rawList = Array.isArray(rawGroupIds)
    ? rawGroupIds
    : typeof rawGroupIds === 'object'
      ? Object.values(rawGroupIds as Record<string, unknown>)
      : [];
  const unique = new Set<string>();
  for (const item of rawList) {
    const cleaned = String(item ?? '').trim();
    if (cleaned) unique.add(cleaned);
  }
  return Array.from(unique);
}

function normalizeStoredContact(
  id: string,
  userId: string,
  val: Partial<ContactRecord>
): ContactRecord {
  return {
    id: val.id || id,
    user_id: val.user_id || userId,
    name: val.name || 'Unnamed Contact',
    phone: val.phone || '',
    email: val.email ?? null,
    company: val.company ?? null,
    city: val.city ?? null,
    notes: val.notes ?? null,
    tags: normalizeContactTags(val.tags),
    group_ids: normalizeContactGroupIds(val.group_ids),
    is_unsubscribed: Boolean(val.is_unsubscribed),
    wa_verified: typeof val.wa_verified === 'boolean' ? val.wa_verified : null,
    wa_checked_at: val.wa_checked_at ?? null,
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || new Date(0).toISOString(),
  };
}

export async function listContacts(
  userId: string,
  search?: string,
  tag?: string,
  groupId?: string,
  unsubscribedFilter?: 'all' | 'active' | 'unsubscribed'
): Promise<ContactRecord[]> {
  const db = requireDb();
  const snapshot = await db.ref(userContactsPath(userId)).get();
  const items: ContactRecord[] = [];
  const q = search?.trim().toLowerCase() || '';
  const tagFilter = tag?.trim().toLowerCase() || '';
  const groupFilter = groupId?.trim() || '';

  snapshot.forEach((child) => {
    const val = child.val() as Partial<ContactRecord> | null;
    if (!val || !child.key) return;
    const contact = normalizeStoredContact(child.key, userId, val);
    if (tagFilter && !contact.tags.includes(tagFilter)) return;
    if (groupFilter && !contact.group_ids.includes(groupFilter)) return;
    if (unsubscribedFilter === 'active' && contact.is_unsubscribed) return;
    if (unsubscribedFilter === 'unsubscribed' && !contact.is_unsubscribed) return;
    if (q) {
      const hay = `${contact.name} ${contact.phone} ${contact.email || ''} ${contact.company || ''} ${contact.city || ''} ${contact.notes || ''} ${contact.tags.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    items.push(contact);
  });

  items.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  return items;
}

export async function listContactTags(userId: string): Promise<Array<{ tag: string; count: number }>> {
  const contacts = await listContacts(userId);
  const counts = new Map<string, number>();
  for (const c of contacts) {
    for (const t of c.tags) {
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export async function getContactById(userId: string, contactId: string): Promise<ContactRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${userContactsPath(userId)}/${contactId}`).get();
  const val = snapshot.val() as Partial<ContactRecord> | null;
  if (!val) {
    throw new ContactServiceError('Contact tidak ditemukan.', 404);
  }
  return normalizeStoredContact(contactId, userId, val);
}

export async function createContact(
  userId: string,
  input: CreateContactInput
): Promise<ContactRecord> {
  const db = requireDb();
  const name = input.name.trim();
  const phone = normalizeContactPhone(input.phone);
  const email = normalizeContactEmail(input.email);
  const company = normalizeOptionalText(input.company, 120);
  const city = normalizeOptionalText(input.city, 80);
  const notes = normalizeOptionalText(input.notes, 500);
  const tags = normalizeContactTags(input.tags);
  const group_ids = await validateUserGroupIds(userId, input.groupIds);

  const existing = await listContacts(userId);
  if (existing.some((c) => c.phone === phone)) {
    throw new ContactServiceError(`Nomor WhatsApp ${phone} sudah ada di daftar contact Anda.`, 409);
  }

  await assertCanCreateContacts(userId, existing.length, 1);

  const id = generateContactId();
  const nowIso = new Date().toISOString();
  const record: ContactRecord = {
    id,
    user_id: userId,
    name,
    phone,
    email,
    company,
    city,
    notes,
    tags,
    group_ids,
    is_unsubscribed: Boolean(input.is_unsubscribed),
    wa_verified: null,
    wa_checked_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await db.ref(`${userContactsPath(userId)}/${id}`).set(record);
  logger.info({ userId, contactId: id, phone, groupCount: group_ids.length }, 'Contact created');
  return record;
}

export async function updateContact(
  userId: string,
  contactId: string,
  input: UpdateContactInput
): Promise<ContactRecord> {
  const db = requireDb();
  const current = await getContactById(userId, contactId);

  const nextName = input.name !== undefined ? input.name.trim() : current.name;
  const nextPhone = input.phone !== undefined ? normalizeContactPhone(input.phone) : current.phone;
  const nextEmail =
    input.email !== undefined ? normalizeContactEmail(input.email) : current.email;
  const nextCompany =
    input.company !== undefined ? normalizeOptionalText(input.company, 120) : current.company;
  const nextCity =
    input.city !== undefined ? normalizeOptionalText(input.city, 80) : current.city;
  const nextNotes =
    input.notes !== undefined ? normalizeOptionalText(input.notes, 500) : current.notes;
  const nextTags = input.tags !== undefined ? normalizeContactTags(input.tags) : current.tags;
  const nextGroupIds =
    input.groupIds !== undefined
      ? await validateUserGroupIds(userId, input.groupIds)
      : current.group_ids;
  const nextUnsubscribed =
    input.is_unsubscribed !== undefined ? Boolean(input.is_unsubscribed) : current.is_unsubscribed;
  const phoneChanged = nextPhone !== current.phone;

  if (phoneChanged) {
    const existing = await listContacts(userId);
    if (existing.some((c) => c.id !== contactId && c.phone === nextPhone)) {
      throw new ContactServiceError(
        `Nomor WhatsApp ${nextPhone} sudah terdaftar pada contact lain.`,
        409
      );
    }
  }

  const updated: ContactRecord = {
    ...current,
    name: nextName,
    phone: nextPhone,
    email: nextEmail,
    company: nextCompany,
    city: nextCity,
    notes: nextNotes,
    tags: nextTags,
    group_ids: nextGroupIds,
    is_unsubscribed: nextUnsubscribed,
    wa_verified: phoneChanged ? null : current.wa_verified,
    wa_checked_at: phoneChanged ? null : current.wa_checked_at,
    updated_at: new Date().toISOString(),
  };

  await db.ref(`${userContactsPath(userId)}/${contactId}`).set(updated);
  logger.info({ userId, contactId, phone: nextPhone }, 'Contact updated');
  return updated;
}

export async function deleteContact(userId: string, contactId: string): Promise<void> {
  const db = requireDb();
  await getContactById(userId, contactId);
  await db.ref(`${userContactsPath(userId)}/${contactId}`).remove();
  logger.info({ userId, contactId }, 'Contact deleted');
}

export async function bulkDeleteContacts(
  userId: string,
  contactIds: string[]
): Promise<{ deleted: number }> {
  const db = requireDb();
  const uniqueIds = Array.from(new Set(contactIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new ContactServiceError('Minimal satu contact harus dipilih.', 400);
  }

  const allContacts = await listContacts(userId);
  const validSet = new Set(allContacts.map((c) => c.id));
  const basePath = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  let deleted = 0;

  for (const id of uniqueIds) {
    if (!validSet.has(id)) continue;
    updates[`${basePath}/${id}`] = null;
    deleted++;
  }

  if (deleted > 0) {
    await db.ref().update(updates);
  }
  logger.info({ userId, deleted }, 'Bulk delete contacts completed');
  return { deleted };
}

export async function bulkSetContactsUnsubscribed(
  userId: string,
  contactIds: string[],
  isUnsubscribed: boolean
): Promise<{ updated: number }> {
  const db = requireDb();
  const uniqueIds = Array.from(new Set(contactIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new ContactServiceError('Minimal satu contact harus dipilih.', 400);
  }

  const allContacts = await listContacts(userId);
  const validSet = new Set(allContacts.map((c) => c.id));
  const basePath = userContactsPath(userId);
  const nowIso = new Date().toISOString();
  const updates: Record<string, unknown> = {};
  let updated = 0;

  for (const id of uniqueIds) {
    if (!validSet.has(id)) continue;
    updates[`${basePath}/${id}/is_unsubscribed`] = Boolean(isUnsubscribed);
    updates[`${basePath}/${id}/updated_at`] = nowIso;
    updated++;
  }

  if (updated > 0) {
    await db.ref().update(updates);
  }
  logger.info({ userId, updated, isUnsubscribed }, 'Bulk set contacts unsubscribed completed');
  return { updated };
}

export async function verifyContactsOnWhatsApp(
  userId: string,
  contactIds: string[]
): Promise<VerifyWhatsAppContactsSummary> {
  const db = requireDb();
  const uniqueIds = Array.from(new Set(contactIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new ContactServiceError('Minimal satu contact harus dipilih untuk dicek.', 400);
  }

  const { sessionKey } = await resolveReadySessionKeyForUser(userId);
  if (!whatsAppCore.isReady(sessionKey)) {
    throw new ContactServiceError(
      'WhatsApp milik akun Anda belum terhubung/dipairing. Pairing terlebih dahulu untuk mengecek nomor WhatsApp.',
      403
    );
  }

  const allContacts = await listContacts(userId);
  const contactById = new Map(allContacts.map((c) => [c.id, c]));
  const targets: ContactRecord[] = [];
  const notFound: string[] = [];

  for (const id of uniqueIds) {
    const c = contactById.get(id);
    if (!c) notFound.push(id);
    else targets.push(c);
  }

  if (targets.length === 0) {
    return { total: 0, verified: 0, invalid: 0, notFound };
  }

  const checkedList = await whatsAppCore.checkWhatsAppNumbers(
    sessionKey,
    targets.map((t) => t.phone)
  );
  const existsByPhone = new Map(checkedList.map((r) => [r.phone, r.exists]));

  const nowIso = new Date().toISOString();
  const basePath = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  let verified = 0;
  let invalid = 0;

  for (const c of targets) {
    const exists = Boolean(existsByPhone.get(c.phone));
    if (exists) verified++;
    else invalid++;
    updates[`${basePath}/${c.id}/wa_verified`] = exists;
    updates[`${basePath}/${c.id}/wa_checked_at`] = nowIso;
    updates[`${basePath}/${c.id}/updated_at`] = nowIso;
  }

  await db.ref().update(updates);
  logger.info({ userId, total: targets.length, verified, invalid }, 'WhatsApp number verification completed');

  return {
    total: targets.length,
    verified,
    invalid,
    notFound,
  };
}

function detectDelimiter(headerLine: string): ',' | ';' {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;

  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }

  return semicolons > commas ? ';' : ',';
}

function parseCsvRows(csvText: string): string[][] {
  const cleanText = csvText.replace(/^\uFEFF/, ''); // Strip UTF-8 BOM
  const firstNewline = cleanText.search(/\r?\n/);
  const firstLine = firstNewline === -1 ? cleanText : cleanText.slice(0, firstNewline);
  const delimiter = detectDelimiter(firstLine);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

function normalizeHeaderName(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

const NAME_HEADERS = new Set(['name', 'nama', 'nama_lengkap', 'full_name', 'contact_name']);
const PHONE_HEADERS = new Set([
  'phone',
  'nomor',
  'nomor_wa',
  'nomor_whatsapp',
  'whatsapp',
  'wa',
  'no_hp',
  'no_wa',
  'hp',
  'telp',
  'phone_number',
]);
const EMAIL_HEADERS = new Set(['email', 'e_mail', 'surel', 'mail']);
const COMPANY_HEADERS = new Set(['company', 'perusahaan', 'instansi', 'organisasi', 'org']);
const CITY_HEADERS = new Set(['city', 'kota', 'domisili', 'lokasi', 'wilayah']);
const NOTES_HEADERS = new Set(['notes', 'note', 'catatan', 'keterangan']);
const TAGS_HEADERS = new Set(['tags', 'tag', 'label', 'kategori']);
const GROUPS_HEADERS = new Set(['groups', 'group', 'grup', 'group_names', 'nama_grup']);

export async function importContactsFromCsv(
  userId: string,
  csvText: string,
  duplicateMode: CsvDuplicateMode = 'update',
  targetGroupIds?: string[]
): Promise<CsvImportSummary> {
  const db = requireDb();
  const rows = parseCsvRows(csvText);

  if (rows.length < 2) {
    throw new ContactServiceError(
      'File CSV kosong atau tidak memiliki baris data. Pastikan ada header (name,phone,email,company,city,notes,tags,groups) dan minimal 1 baris data.',
      400
    );
  }

  const headers = rows[0].map(normalizeHeaderName);
  const nameIdx = headers.findIndex((h) => NAME_HEADERS.has(h));
  const phoneIdx = headers.findIndex((h) => PHONE_HEADERS.has(h));
  const emailIdx = headers.findIndex((h) => EMAIL_HEADERS.has(h));
  const companyIdx = headers.findIndex((h) => COMPANY_HEADERS.has(h));
  const cityIdx = headers.findIndex((h) => CITY_HEADERS.has(h));
  const notesIdx = headers.findIndex((h) => NOTES_HEADERS.has(h));
  const tagsIdx = headers.findIndex((h) => TAGS_HEADERS.has(h));
  const groupsIdx = headers.findIndex((h) => GROUPS_HEADERS.has(h));

  if (nameIdx === -1 || phoneIdx === -1) {
    throw new ContactServiceError(
      'Header CSV wajib memiliki kolom nama (name/nama) dan nomor WhatsApp (phone/nomor_whatsapp/whatsapp).',
      400
    );
  }

  const validatedTargetGroupIds = await validateUserGroupIds(userId, targetGroupIds);

  const [existingContacts, existingGroups] = await Promise.all([
    listContacts(userId),
    listContactGroups(userId),
  ]);

  const existingByPhone = new Map<string, ContactRecord>();
  for (const c of existingContacts) {
    existingByPhone.set(c.phone, c);
  }

  const groupIdByLowerName = new Map<string, string>();
  for (const g of existingGroups) {
    groupIdByLowerName.set(g.name.toLowerCase(), g.id);
  }

  const basePath = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  const summary: CsvImportSummary = {
    totalRows: rows.length - 1,
    created: 0,
    updated: 0,
    skipped: 0,
    groupsCreated: [],
    errors: [],
  };

  // Pre-collect any group names in CSV so we can auto-create missing groups cleanly
  if (groupsIdx !== -1) {
    const pendingGroupNames = new Map<string, string>();
    for (let i = 1; i < rows.length; i++) {
      const rawGroups = (rows[i][groupsIdx] || '').trim();
      if (!rawGroups) continue;
      for (const part of rawGroups.split(/[|;]+/)) {
        const cleaned = part.trim().slice(0, 80);
        if (!cleaned) continue;
        const lower = cleaned.toLowerCase();
        if (!groupIdByLowerName.has(lower) && !pendingGroupNames.has(lower)) {
          pendingGroupNames.set(lower, cleaned);
        }
      }
    }
    for (const [lower, groupName] of pendingGroupNames.entries()) {
      const createdGroup = await createContactGroup(userId, { name: groupName });
      groupIdByLowerName.set(lower, createdGroup.id);
      summary.groupsCreated.push(createdGroup.name);
    }
  }

  const nowIso = new Date().toISOString();
  let newContactsCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const rowNumber = i + 1;
    const cols = rows[i];
    const rawName = (cols[nameIdx] || '').trim();
    const rawPhone = (cols[phoneIdx] || '').trim();
    const rawEmail = emailIdx !== -1 ? (cols[emailIdx] || '').trim() : '';
    const rawCompany = companyIdx !== -1 ? (cols[companyIdx] || '').trim() : '';
    const rawCity = cityIdx !== -1 ? (cols[cityIdx] || '').trim() : '';
    const rawNotes = notesIdx !== -1 ? (cols[notesIdx] || '').trim() : '';
    const rawTags = tagsIdx !== -1 ? (cols[tagsIdx] || '').trim() : '';
    const rawGroups = groupsIdx !== -1 ? (cols[groupsIdx] || '').trim() : '';

    const parsedTags = normalizeContactTags(rawTags);
    const rowGroupIds: string[] = [...validatedTargetGroupIds];
    if (rawGroups) {
      for (const part of rawGroups.split(/[|;]+/)) {
        const gid = groupIdByLowerName.get(part.trim().toLowerCase());
        if (gid) rowGroupIds.push(gid);
      }
    }
    const uniqueRowGroupIds = Array.from(new Set(rowGroupIds));

    if (!rawName) {
      summary.errors.push({ row: rowNumber, reason: 'Nama kosong' });
      continue;
    }

    let normalizedPhone: string;
    try {
      normalizedPhone = normalizeContactPhone(rawPhone);
    } catch {
      summary.errors.push({ row: rowNumber, reason: `Nomor WhatsApp tidak valid: "${rawPhone}"` });
      continue;
    }

    let normalizedEmail: string | null = null;
    try {
      normalizedEmail = normalizeContactEmail(rawEmail);
    } catch {
      summary.errors.push({ row: rowNumber, reason: `Format email tidak valid: "${rawEmail}"` });
      continue;
    }

    const normalizedCompany = normalizeOptionalText(rawCompany, 120);
    const normalizedCity = normalizeOptionalText(rawCity, 80);
    const normalizedNotes = normalizeOptionalText(rawNotes, 500);

    const existing = existingByPhone.get(normalizedPhone);
    if (existing) {
      if (duplicateMode === 'skip') {
        summary.skipped++;
        continue;
      }

      const mergedTags =
        parsedTags.length > 0
          ? Array.from(new Set([...existing.tags, ...parsedTags]))
          : existing.tags;

      const mergedGroupIds =
        uniqueRowGroupIds.length > 0
          ? Array.from(new Set([...existing.group_ids, ...uniqueRowGroupIds]))
          : existing.group_ids;

      const updatedRecord: ContactRecord = {
        ...existing,
        name: rawName.slice(0, 120),
        email: normalizedEmail ?? existing.email,
        company: normalizedCompany ?? existing.company,
        city: normalizedCity ?? existing.city,
        notes: normalizedNotes ?? existing.notes,
        tags: mergedTags,
        group_ids: mergedGroupIds,
        updated_at: nowIso,
      };
      updates[`${basePath}/${existing.id}`] = updatedRecord;
      existingByPhone.set(normalizedPhone, updatedRecord);
      summary.updated++;
    } else {
      newContactsCount++;
      const id = generateContactId();
      const newRecord: ContactRecord = {
        id,
        user_id: userId,
        name: rawName.slice(0, 120),
        phone: normalizedPhone,
        email: normalizedEmail,
        company: normalizedCompany,
        city: normalizedCity,
        notes: normalizedNotes,
        tags: parsedTags,
        group_ids: uniqueRowGroupIds,
        is_unsubscribed: false,
        wa_verified: null,
        wa_checked_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      updates[`${basePath}/${id}`] = newRecord;
      existingByPhone.set(normalizedPhone, newRecord);
      summary.created++;
    }
  }

  if (newContactsCount > 0) {
    await assertCanCreateContacts(userId, existingContacts.length, newContactsCount);
  }

  if (Object.keys(updates).length > 0) {
    await db.ref().update(updates);
  }

  logger.info(
    { userId, ...summary, errorCount: summary.errors.length },
    'CSV contacts import completed'
  );

  return summary;
}
