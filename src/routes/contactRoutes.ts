import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { requireWriteRole } from '../services/dashboardAuth.js';
import {
  ContactServiceError,
  createContact,
  deleteContact,
  getContactById,
  importContactsFromCsv,
  listContacts,
  listContactTags,
  updateContact,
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

const optionalTagsSchema = z.union([z.array(z.string()), z.string(), z.null()]).optional();

const createContactSchema = z.object({
  name: z.string().trim().min(1, 'Nama wajib diisi').max(120, 'Nama maksimal 120 karakter'),
  phone: z.string().trim().min(8, 'Nomor WhatsApp minimal 8 digit').max(32),
  email: optionalEmailSchema,
  tags: optionalTagsSchema,
});

const updateContactSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama tidak boleh kosong').max(120).optional(),
    phone: z.string().trim().min(8, 'Nomor WhatsApp minimal 8 digit').max(32).optional(),
    email: optionalEmailSchema,
    tags: optionalTagsSchema,
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.phone !== undefined ||
      data.email !== undefined ||
      data.tags !== undefined,
    { message: 'Minimal satu field (name, phone, email, atau tags) harus diisi.' }
  );

router.get('/template', (_req, res) => {
  const csvTemplate = [
    'name,phone,email,tags',
    'Budi Santoso,081234567890,budi@example.com,vip|customer',
    'Siti Rahma,6289876543210,siti@example.com,customer',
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
  const contacts = await listContacts(userId, search, tag);

  res.json({
    success: true,
    data: contacts,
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

router.post('/import', requireWriteRole, csvUpload.single('file'), async (req, res) => {
  const userId = resolveRequestUserId(req);
  const rawMode = String(req.body?.mode || req.query.mode || 'update').toLowerCase();
  const mode: CsvDuplicateMode = rawMode === 'skip' ? 'skip' : 'update';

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

  const summary = await importContactsFromCsv(userId, csvText, mode);
  res.json({
    success: true,
    message: `Import selesai: ${summary.created} dibuat, ${summary.updated} diperbarui, ${summary.skipped} dilewati, ${summary.errors.length} gagal.`,
    data: summary,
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
