import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { isAdminRole, requireSuperAdminSession } from '../services/dashboardAuth.js';
import {
  TARIF_BILLED_CYCLES,
  createTarif,
  deleteTarif,
  getTarifById,
  listTarifs,
  updateTarif,
  type ListTarifFilters,
} from '../services/tarifService.js';

const router = Router();

const tarifIdSchema = z
  .string()
  .regex(/^trf_[a-f0-9]{16}$/, 'Format ID tarif tidak valid.');

const currencySchema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .refine((val) => /^[A-Z]{3}$/.test(val), {
    message: 'Mata uang (unit) harus 3 huruf kode ISO 4217 (contoh: IDR, USD, EUR).',
  });

const billedSchema = z.enum(TARIF_BILLED_CYCLES, {
  message: 'Periode penagihan (billed) harus "monthly" atau "yearly".',
});

const priceSchema = z
  .number({ message: 'Harga harus berupa angka.' })
  .finite('Harga harus berupa angka yang valid.')
  .min(0, 'Harga minimal 0.')
  .max(1_000_000_000, 'Harga maksimal 1.000.000.000.')
  .refine((val) => Math.abs(Math.round(val * 100) - val * 100) < 1e-6, {
    message: 'Harga maksimal memiliki 2 angka di belakang koma.',
  });

const optionalPriceSchema = z.union([priceSchema, z.null()]).optional();

const optionalTextSchema = (maxLen: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed.length === 0 ? null : trimmed;
    })
    .refine((val) => val === undefined || val === null || val.length <= maxLen, {
      message: `${label} maksimal ${maxLen} karakter.`,
    });

const limitNumberSchema = z
  .union([
    z.number().int('Kuota harus berupa bilangan bulat.').min(1, 'Kuota minimal 1.').max(1_000_000_000),
    z.null(),
  ])
  .optional();

const limitsSchema = z
  .object({
    max_sessions: limitNumberSchema,
    max_messages_per_month: limitNumberSchema,
    max_api_keys: limitNumberSchema,
    allow_broadcast: z.boolean().optional(),
    max_contacts: limitNumberSchema,
    max_contact_groups: limitNumberSchema,
  })
  .optional();

const featuresSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'Item fitur tidak boleh kosong.')
      .max(160, 'Setiap item fitur maksimal 160 karakter.')
  )
  .max(20, 'Maksimal 20 item fitur.')
  .optional();

const createTarifSchema = z
  .object({
    name: z.string().trim().min(2, 'Nama tarif minimal 2 karakter.').max(120, 'Nama tarif maksimal 120 karakter.'),
    description: optionalTextSchema(1000, 'Deskripsi'),
    price: priceSchema,
    original_price: optionalPriceSchema,
    unit: currencySchema.optional().default('IDR'),
    billed: billedSchema,
    badge: optionalTextSchema(40, 'Badge'),
    features: featuresSchema.default([]),
    limits: limitsSchema,
    trial_days: z
      .number()
      .int('Masa trial harus bilangan bulat.')
      .min(0, 'Masa trial minimal 0 hari.')
      .max(365, 'Masa trial maksimal 365 hari.')
      .optional()
      .default(0),
    sort_order: z
      .number()
      .int('Urutan tampilan harus bilangan bulat.')
      .min(0, 'Urutan tampilan minimal 0.')
      .max(9999, 'Urutan tampilan maksimal 9999.')
      .optional()
      .default(0),
    is_active: z.boolean().optional().default(true),
  })
  .refine(
    (data) =>
      data.original_price === undefined ||
      data.original_price === null ||
      data.original_price >= data.price,
    {
      path: ['original_price'],
      message: 'Harga coret (original_price) tidak boleh lebih kecil dari harga jual (price).',
    }
  );

const updateTarifSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Nama tarif minimal 2 karakter.')
      .max(120, 'Nama tarif maksimal 120 karakter.')
      .optional(),
    description: optionalTextSchema(1000, 'Deskripsi'),
    price: priceSchema.optional(),
    original_price: optionalPriceSchema,
    unit: currencySchema.optional(),
    billed: billedSchema.optional(),
    badge: optionalTextSchema(40, 'Badge'),
    features: featuresSchema,
    limits: limitsSchema,
    trial_days: z
      .number()
      .int('Masa trial harus bilangan bulat.')
      .min(0, 'Masa trial minimal 0 hari.')
      .max(365, 'Masa trial maksimal 365 hari.')
      .optional(),
    sort_order: z
      .number()
      .int('Urutan tampilan harus bilangan bulat.')
      .min(0, 'Urutan tampilan minimal 0.')
      .max(9999, 'Urutan tampilan maksimal 9999.')
      .optional(),
    is_active: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.price !== undefined ||
      data.original_price !== undefined ||
      data.unit !== undefined ||
      data.billed !== undefined ||
      data.badge !== undefined ||
      data.features !== undefined ||
      data.limits !== undefined ||
      data.trial_days !== undefined ||
      data.sort_order !== undefined ||
      data.is_active !== undefined,
    { message: 'Minimal satu field harus diisi untuk diperbarui.' }
  );

const queryBooleanSchema = z
  .enum(['true', 'false'])
  .transform((val) => val === 'true');

router.get('/', async (req, res) => {
  const canManage = req.dashboardUser?.role === 'super_admin';
  const canViewInactive = isAdminRole(req.dashboardUser?.role);

  const filters: ListTarifFilters = {};

  if (typeof req.query.unit === 'string' && req.query.unit.trim().length > 0) {
    filters.unit = currencySchema.parse(req.query.unit);
  }
  if (typeof req.query.billed === 'string' && req.query.billed.trim().length > 0) {
    filters.billed = billedSchema.parse(req.query.billed);
  }
  if (typeof req.query.search === 'string' && req.query.search.trim().length > 0) {
    filters.search = req.query.search.trim();
  }

  if (canViewInactive) {
    if (typeof req.query.is_active === 'string' && req.query.is_active.trim().length > 0) {
      filters.is_active = queryBooleanSchema.parse(req.query.is_active.trim().toLowerCase());
    }
  } else {
    filters.is_active = true;
  }

  const items = await listTarifs(filters);

  res.json({
    success: true,
    data: items,
    meta: {
      total: items.length,
      can_manage: canManage,
      can_view_inactive: canViewInactive,
      contact_wa: config.subscription.contactWa || null,
    },
  });
});

router.get('/:id', async (req, res) => {
  const id = tarifIdSchema.parse(String(req.params.id));
  const includeInactive = isAdminRole(req.dashboardUser?.role);
  const tarif = await getTarifById(id, { includeInactive });

  res.json({
    success: true,
    data: tarif,
  });
});

router.post('/', requireSuperAdminSession, async (req, res) => {
  const payload = createTarifSchema.parse(req.body);
  const actor = req.dashboardUser
    ? { id: req.dashboardUser.id, username: req.dashboardUser.username }
    : undefined;

  const created = await createTarif(payload, actor);

  res.status(201).json({
    success: true,
    message: 'Tarif berhasil ditambahkan.',
    data: created,
  });
});

router.patch('/:id', requireSuperAdminSession, async (req, res) => {
  const id = tarifIdSchema.parse(String(req.params.id));
  const payload = updateTarifSchema.parse(req.body);
  const actor = req.dashboardUser
    ? { id: req.dashboardUser.id, username: req.dashboardUser.username }
    : undefined;

  const updated = await updateTarif(id, payload, actor);

  res.json({
    success: true,
    message: 'Tarif berhasil diperbarui.',
    data: updated,
  });
});

router.delete('/:id', requireSuperAdminSession, async (req, res) => {
  const id = tarifIdSchema.parse(String(req.params.id));
  const actor = req.dashboardUser
    ? { id: req.dashboardUser.id, username: req.dashboardUser.username }
    : undefined;

  await deleteTarif(id, actor);

  res.json({
    success: true,
    message: 'Tarif berhasil dihapus.',
  });
});

export default router;
