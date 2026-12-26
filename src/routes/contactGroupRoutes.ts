import { Router } from 'express';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { requireWriteRole } from '../services/dashboardAuth.js';
import {
  addMembersToGroup,
  createContactGroup,
  createContactInGroup,
  deleteContactGroup,
  getContactGroupById,
  importWhatsAppGroupMembers,
  listContactGroups,
  listUserWhatsAppGroups,
  removeMembersFromGroup,
  updateContactGroup,
  verifyGroupMembersOnWhatsApp,
} from '../services/contactGroupService.js';

const router = Router();

const groupIdSchema = z
  .string()
  .regex(/^cgrp_[a-f0-9]{16}$/, 'Format ID grup contact tidak valid.');

const contactIdSchema = z
  .string()
  .regex(/^cnt_[a-f0-9]{16}$/, 'Format ID contact tidak valid.');

const optionalDescriptionSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed.slice(0, 300);
  });

const optionalColorSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || /^#[0-9a-fA-F]{6}$/.test(val), {
    message: 'Format warna harus hex 6 digit (contoh: #25d366).',
  });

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

const createGroupSchema = z.object({
  name: z.string().trim().min(1, 'Nama grup wajib diisi').max(80, 'Nama grup maksimal 80 karakter'),
  description: optionalDescriptionSchema,
  color: optionalColorSchema,
  contactIds: z.array(contactIdSchema).optional(),
});

const updateGroupSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama grup tidak boleh kosong').max(80).optional(),
    description: optionalDescriptionSchema,
    color: optionalColorSchema,
  })
  .refine(
    (data) =>
      data.name !== undefined || data.description !== undefined || data.color !== undefined,
    { message: 'Minimal satu field (name, description, atau color) harus diisi.' }
  );

const membersIdsSchema = z.object({
  contactIds: z
    .array(contactIdSchema)
    .min(1, 'Minimal satu contact harus dipilih.')
    .max(500, 'Maksimal 500 contact dalam satu permintaan.'),
});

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

const createContactInGroupSchema = z.object({
  name: z.string().trim().min(1, 'Nama wajib diisi').max(120, 'Nama maksimal 120 karakter'),
  phone: z.string().trim().min(8, 'Nomor WhatsApp minimal 8 digit').max(32),
  email: optionalEmailSchema,
  company: optionalTextSchema(120),
  city: optionalTextSchema(80),
  notes: optionalTextSchema(500),
  tags: z.union([z.array(z.string()), z.string(), z.null()]).optional(),
  groupIds: z.array(groupIdSchema).optional(),
  is_unsubscribed: z.boolean().optional(),
  attachIfExists: z.boolean().optional(),
});

const importWaGroupSchema = z.object({
  waGroupJid: z.string().trim().min(5, 'ID grup WhatsApp wajib diisi'),
  targetGroupId: z.union([groupIdSchema, z.null()]).optional(),
  newGroupName: optionalTextSchema(80),
  color: optionalColorSchema,
});

// List grup WhatsApp aktif dari sesi Baileys user
router.get('/whatsapp-groups', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const waGroups = await listUserWhatsAppGroups(userId);
  res.json({
    success: true,
    data: waGroups,
  });
});

// Import member dari grup WhatsApp asli ke Contact Group
router.post('/import-whatsapp-group', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = importWaGroupSchema.parse(req.body);
  const result = await importWhatsAppGroupMembers(userId, payload);

  res.status(201).json({
    success: true,
    message: `Import dari "${result.waGroupSubject}" selesai: ${result.createdContacts} contact baru, ${result.attachedContacts} contact lama ditambahkan, ${result.alreadyMembers} sudah member.`,
    data: result,
  });
});

// List semua grup contact milik user
router.get('/', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const groups = await listContactGroups(userId, search);

  res.json({
    success: true,
    data: groups,
  });
});

// Detail grup contact beserta daftar member
router.get('/:id', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const group = await getContactGroupById(userId, groupId);

  res.json({
    success: true,
    data: group,
  });
});

// Export CSV member grup
router.get('/:id/export', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const group = await getContactGroupById(userId, groupId);

  const csvEscape = (v: unknown) => {
    const raw = String(v ?? '');
    // Netralisasi CSV Formula Injection (=, +, -, @, tab, CR)
    const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${neutralized.replace(/"/g, '""')}"`;
  };
  const lines = [
    'name,phone,email,company,city,notes,tags,groups,is_unsubscribed,wa_verified',
    ...group.members.map((m) =>
      [
        csvEscape(m.name),
        csvEscape(m.phone),
        csvEscape(m.email || ''),
        csvEscape(m.company || ''),
        csvEscape(m.city || ''),
        csvEscape(m.notes || ''),
        csvEscape((m.tags || []).join('|')),
        csvEscape(group.name),
        csvEscape(m.is_unsubscribed ? 'yes' : 'no'),
        csvEscape(m.wa_verified === null ? 'unchecked' : m.wa_verified ? 'valid' : 'invalid'),
      ].join(',')
    ),
  ];

  const safeSlug = group.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || group.id;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="group-${safeSlug}.csv"`);
  res.send(lines.join('\n') + '\n');
});

// Verifikasi nomor WhatsApp semua member grup
router.post('/:id/verify-whatsapp', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const result = await verifyGroupMembersOnWhatsApp(userId, groupId);

  res.json({
    success: true,
    message: `Verifikasi grup selesai: ${result.verified} nomor aktif di WhatsApp, ${result.invalid} tidak terdaftar.`,
    data: result,
  });
});

// Buat grup contact baru
router.post('/', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const payload = createGroupSchema.parse(req.body);
  const created = await createContactGroup(userId, payload);

  res.status(201).json({
    success: true,
    message: 'Grup contact berhasil dibuat.',
    data: created,
  });
});

// Perbarui grup contact
router.patch('/:id', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const payload = updateGroupSchema.parse(req.body);
  const updated = await updateContactGroup(userId, groupId, payload);

  res.json({
    success: true,
    message: 'Grup contact berhasil diperbarui.',
    data: updated,
  });
});

// Hapus grup contact (sekaligus melepaskan relasi dari semua member)
router.delete('/:id', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const result = await deleteContactGroup(userId, groupId);

  res.json({
    success: true,
    message: 'Grup contact berhasil dihapus.',
    data: result,
  });
});

// Tambahkan contact yang sudah ada sebagai member grup
router.post('/:id/members', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const payload = membersIdsSchema.parse(req.body);
  const result = await addMembersToGroup(userId, groupId, payload.contactIds);

  res.json({
    success: true,
    message: `${result.added} contact berhasil ditambahkan ke grup.`,
    data: result,
  });
});

// Input contact baru dan langsung di-tag ke grup ini
router.post('/:id/members/new-contact', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const payload = createContactInGroupSchema.parse(req.body);
  const result = await createContactInGroup(userId, groupId, payload);

  res.status(result.created ? 201 : 200).json({
    success: true,
    message: result.created
      ? 'Contact baru berhasil dibuat dan ditambahkan ke grup.'
      : result.attached
        ? 'Contact yang sudah terdaftar berhasil ditambahkan ke grup.'
        : 'Contact tersebut sudah menjadi member grup ini.',
    data: result,
  });
});

// Keluarkan banyak member sekaligus dari grup
router.post('/:id/members/remove', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const payload = membersIdsSchema.parse(req.body);
  const result = await removeMembersFromGroup(userId, groupId, payload.contactIds);

  res.json({
    success: true,
    message: `${result.removed} member berhasil dikeluarkan dari grup.`,
    data: result,
  });
});

// Keluarkan 1 member dari grup
router.delete('/:id/members/:contactId', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  const groupId = groupIdSchema.parse(String(req.params.id));
  const contactId = contactIdSchema.parse(String(req.params.contactId));
  const result = await removeMembersFromGroup(userId, groupId, [contactId]);

  res.json({
    success: true,
    message: 'Member berhasil dikeluarkan dari grup.',
    data: result,
  });
});

export default router;
