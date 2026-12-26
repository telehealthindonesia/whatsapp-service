import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { requireWriteRole } from '../services/dashboardAuth.js';
import {
  ContactServiceError,
  bulkDeleteContacts,
  bulkSetContactsUnsubscribed,
  createContact,
  deleteContact,
  getContactById,
  importContactsFromCsv,
  listContacts,
  listContactTags,
  updateContact,
  verifyContactsOnWhatsApp,
  type CsvDuplicateMode,
} from '../services/contactService.js';

const router = Router();

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
});

const contactIdSchema = z
  .string()
  .regex(/^cnt_[a-f0-9]{16}$/, 'Format ID contact tidak valid.');

const groupIdSchema = z
  .string()
  .regex(/^cgrp_[a-f0-9]{16}$/, 'Format ID grup contact tidak valid.');

const optionalEmailSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine(
    (val) => {
      if (val === undefined || val === null) return true;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
    },
    { message: 'Format email tidak valid' }
  );

const optionalTextSchema = (maxLen: number) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed.length === 0 ? null : trimmed.slice(0, maxLen);
    });

const optionalTagsSchema = z.union([z.array(z.string()), z.string(), z.null()]).optional();
const optionalGroupIdsSchema = z.union([z.array(groupIdSchema), z.null()]).optional();

const createContactSchema = z.object({
  name: z.string().trim().min(1, 'Nama wajib diisi').max(120, 'Nama maksimal 120 karakter'),
  phone: z.string().trim().min(8, 'Nomor WhatsApp minimal 8 digit').max(32),
  email: optionalEmailSchema,
  company: optionalTextSchema(120),
  city: optionalTextSchema(80),
  notes: optionalTextSchema(500),
  tags: optionalTagsSchema,
  groupIds: optionalGroupIdsSchema,
  is_unsubscribed: z.boolean().optional(),
});

const updateContactSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama tidak boleh kosong').max(120).optional(),
    phone: z.string().trim().min(8, 'Nomor WhatsApp minimal 8 digit').max(32).optional(),
    email: optionalEmailSchema,
    company: optionalTextSchema(120),
    city: optionalTextSchema(80),
    notes: optionalTextSchema(500),
    tags: optionalTagsSchema,
    groupIds: optionalGroupIdsSchema,
    is_unsubscribed: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.phone !== undefined ||
      data.email !== undefined ||
      data.company !== undefined ||
      data.city !== undefined ||
      data.notes !== undefined ||
      data.tags !== undefined ||
      data.groupIds !== undefined ||
      data.is_unsubscribed !== undefined,
    { message: 'Minimal satu field harus diisi untuk diperbarui.' }
  );

const bulkContactIdsSchema = z.object({
  contactIds: z
    .array(contactIdSchema)
    .min(1, 'Minimal satu contact harus dipilih.')
    .max(500, 'Maksimal 500 contact dalam satu permintaan.'),
});

const bulkUnsubscribedSchema = bulkContactIdsSchema.extend({
  is_unsubscribed: z.boolean(),
});

function parseGroupIdsField(raw: unknown): string[] | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const parsed = raw.map((v) => String(v).trim()).filter(Boolean);
    return parsed.length > 0 ? parsed : undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) {
          const parsed = arr.map((v) => String(v).trim()).filter(Boolean);
          return parsed.length > 0 ? parsed : undefined;
        }
      } catch {
        // fallback ke split koma
      }
    }
    const parsed = trimmed.split(/[|,;]+/).map((v) => v.trim()).filter(Boolean);
    return parsed.length > 0 ? parsed : undefined;
  }
  return undefined;
}

router.get('/template', (_req, res) => {
  const csvTemplate = [
    'name,phone,email,company,city,notes,tags,groups',
    'Budi Santoso,081234567890,budi@example.com,PT Maju Jaya,Jakarta,Pelanggan prioritas,vip|customer,Pelanggan VIP|Jakarta',
    'Siti Rahma,6289876543210,siti@example.com,CV Berkah,Bandung,Follow up bulanan,customer,Customer Reguler',
  ].join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="contacts-template.csv"');
  res.send(csvTemplate + '\n');
});

router.get('/tags', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const tags = await listContactTags(userId);
  res.json({
    success: true,
    data: tags,
  });
});

router.get('/', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
  const groupId = typeof req.query.groupId === 'string' ? req.query.groupId : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const unsubscribedFilter =
    status === 'active' || status === 'unsubscribed' ? status : 'all';

  const contacts = await listContacts(userId, search, tag, groupId, unsubscribedFilter);

  res.json({
    success: true,
    data: contacts,
  });
});

router.post('/bulk-delete', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = bulkContactIdsSchema.parse(req.body);
  const result = await bulkDeleteContacts(userId, payload.contactIds);

  res.json({
    success: true,
    message: `${result.deleted} contact berhasil dihapus.`,
    data: result,
  });
});

router.post('/bulk-unsubscribed', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = bulkUnsubscribedSchema.parse(req.body);
  const result = await bulkSetContactsUnsubscribed(
    userId,
    payload.contactIds,
    payload.is_unsubscribed
  );

  res.json({
    success: true,
    message: payload.is_unsubscribed
      ? `${result.updated} contact ditandai Opt-out (DND).`
      : `${result.updated} contact diaktifkan kembali untuk broadcast.`,
    data: result,
  });
});

router.post('/verify-whatsapp', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = bulkContactIdsSchema.parse(req.body);
  const summary = await verifyContactsOnWhatsApp(userId, payload.contactIds);

  res.json({
    success: true,
    message: `Verifikasi selesai: ${summary.verified} aktif di WhatsApp, ${summary.invalid} tidak terdaftar.`,
    data: summary,
  });
});

router.post('/import', requireWriteRole, csvUpload.single('file'), async (req, res) => {
  const userId = resolveRequestUserId(req);
  const rawMode = String(req.body?.mode || req.query.mode || 'update').toLowerCase();
  const mode: CsvDuplicateMode = rawMode === 'skip' ? 'skip' : 'update';
  const targetGroupIds = parseGroupIdsField(req.body?.groupIds);

  let csvText = '';
  if (req.file?.buffer) {
    csvText = req.file.buffer.toString('utf8');
  } else if (typeof req.body?.csv === 'string' && req.body.csv.trim().length > 0) {
    csvText = req.body.csv;
  } else {
    throw new ContactServiceError(
      'File CSV (field "file") atau teks CSV (field "csv") wajib dikirim.',
      400
    );
  }

  const summary = await importContactsFromCsv(userId, csvText, mode, targetGroupIds);
  res.json({
    success: true,
    message: `Import selesai: ${summary.created} dibuat, ${summary.updated} diperbarui, ${summary.skipped} dilewati, ${summary.errors.length} gagal.`,
    data: summary,
  });
});

router.get('/:id', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const contactId = contactIdSchema.parse(String(req.params.id));
  const contact = await getContactById(userId, contactId);

  res.json({
    success: true,
    data: contact,
  });
});

router.post('/', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = createContactSchema.parse(req.body);
  const created = await createContact(userId, payload);

  res.status(201).json({
    success: true,
    message: 'Contact berhasil ditambahkan.',
    data: created,
  });
});

router.patch('/:id', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const contactId = contactIdSchema.parse(String(req.params.id));
  const payload = updateContactSchema.parse(req.body);
  const updated = await updateContact(userId, contactId, payload);

  res.json({
    success: true,
    message: 'Contact berhasil diperbarui.',
    data: updated,
  });
});

router.delete('/:id', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const contactId = contactIdSchema.parse(String(req.params.id));
  await deleteContact(userId, contactId);

  res.json({
    success: true,
    message: 'Contact berhasil dihapus.',
  });
});

export default router;
