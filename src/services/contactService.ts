import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { cleanPhoneNumber } from '../utils/phone.js';
import { logger } from '../utils/logger.js';

export interface ContactRecord {
  id: string;
  user_id: string;
  name: string;
  phone: string;
  email: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface CreateContactInput {
  name: string;
  phone: string;
  email?: string | null;
  tags?: string[] | string | null;
}

export interface UpdateContactInput {
  name?: string;
  phone?: string;
  email?: string | null;
  tags?: string[] | string | null;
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
  errors: CsvImportRowError[];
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

function userContactsPath(userId: string): string {
  return `${CONTACTS_ROOT_PATH}/${sanitizeKey(userId)}`;
}

function generateContactId(): string {
  return `cnt_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeContactPhone(rawPhone: string): string {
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

function normalizeContactTags(rawTags?: string[] | string | null): string[] {
  if (!rawTags) return [];
  const rawList = Array.isArray(rawTags)
    ? rawTags
    : rawTags.split(/[|,;]+/);

  const unique = new Set<string>();
  for (const item of rawList) {
    const cleaned = String(item).trim().toLowerCase().slice(0, 40);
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
    tags: normalizeContactTags(val.tags),
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || new Date(0).toISOString(),
  };
}

export async function listContacts(
  userId: string,
  search?: string,
  tag?: string
): Promise<ContactRecord[]> {
  const db = requireDb();
  const snapshot = await db.ref(userContactsPath(userId)).get();
  const items: ContactRecord[] = [];
  const q = search?.trim().toLowerCase() || '';
  const tagFilter = tag?.trim().toLowerCase() || '';

  snapshot.forEach((child) => {
    const val = child.val() as Partial<ContactRecord> | null;
    if (!val || !child.key) return;
    const contact = normalizeStoredContact(child.key, userId, val);
    if (tagFilter && !contact.tags.includes(tagFilter)) return;
    if (q) {
      const hay = `${contact.name} ${contact.phone} ${contact.email || ''} ${contact.tags.join(' ')}`.toLowerCase();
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
  const tags = normalizeContactTags(input.tags);

  const existing = await listContacts(userId);
  if (existing.some((c) => c.phone === phone)) {
    throw new ContactServiceError(`Nomor WhatsApp ${phone} sudah ada di daftar contact Anda.`, 409);
  }

  const id = generateContactId();
  const nowIso = new Date().toISOString();
  const record: ContactRecord = {
    id,
    user_id: userId,
    name,
    phone,
    email,
    tags,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await db.ref(`${userContactsPath(userId)}/${id}`).set(record);
  logger.info({ userId, contactId: id, phone }, 'Contact created');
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
  const nextTags = input.tags !== undefined ? normalizeContactTags(input.tags) : current.tags;

  if (nextPhone !== current.phone) {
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
    tags: nextTags,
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
const TAGS_HEADERS = new Set(['tags', 'tag', 'group', 'groups', 'grup', 'label', 'kategori']);

export async function importContactsFromCsv(
  userId: string,
  csvText: string,
  duplicateMode: CsvDuplicateMode = 'update'
): Promise<CsvImportSummary> {
  const db = requireDb();
  const rows = parseCsvRows(csvText);

  if (rows.length < 2) {
    throw new ContactServiceError(
      'File CSV kosong atau tidak memiliki baris data. Pastikan ada header (name,phone,email,tags) dan minimal 1 baris data.',
      400
    );
  }

  const headers = rows[0].map(normalizeHeaderName);
  const nameIdx = headers.findIndex((h) => NAME_HEADERS.has(h));
  const phoneIdx = headers.findIndex((h) => PHONE_HEADERS.has(h));
  const emailIdx = headers.findIndex((h) => EMAIL_HEADERS.has(h));
  const tagsIdx = headers.findIndex((h) => TAGS_HEADERS.has(h));

  if (nameIdx === -1 || phoneIdx === -1) {
    throw new ContactServiceError(
      'Header CSV wajib memiliki kolom nama (name/nama) dan nomor WhatsApp (phone/nomor_whatsapp/whatsapp).',
      400
    );
  }

  const existingContacts = await listContacts(userId);
  const existingByPhone = new Map<string, ContactRecord>();
  for (const c of existingContacts) {
    existingByPhone.set(c.phone, c);
  }

  const basePath = userContactsPath(userId);
  const updates: Record<string, unknown> = {};
  const summary: CsvImportSummary = {
    totalRows: rows.length - 1,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
  };

  const nowIso = new Date().toISOString();

  for (let i = 1; i < rows.length; i++) {
    const rowNumber = i + 1;
    const cols = rows[i];
    const rawName = (cols[nameIdx] || '').trim();
    const rawPhone = (cols[phoneIdx] || '').trim();
    const rawEmail = emailIdx !== -1 ? (cols[emailIdx] || '').trim() : '';
    const rawTags = tagsIdx !== -1 ? (cols[tagsIdx] || '').trim() : '';
    const parsedTags = normalizeContactTags(rawTags);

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

      const updatedRecord: ContactRecord = {
        ...existing,
        name: rawName.slice(0, 120),
        email: normalizedEmail ?? existing.email,
        tags: mergedTags,
        updated_at: nowIso,
      };
      updates[`${basePath}/${existing.id}`] = updatedRecord;
      existingByPhone.set(normalizedPhone, updatedRecord);
      summary.updated++;
    } else {
      const id = generateContactId();
      const newRecord: ContactRecord = {
        id,
        user_id: userId,
        name: rawName.slice(0, 120),
        phone: normalizedPhone,
        email: normalizedEmail,
        tags: parsedTags,
        created_at: nowIso,
        updated_at: nowIso,
      };
      updates[`${basePath}/${id}`] = newRecord;
      existingByPhone.set(normalizedPhone, newRecord);
      summary.created++;
    }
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
