import { Router } from 'express';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { requireSuperAdminSession, requireWriteRole } from '../services/dashboardAuth.js';
import {
  VOUCHER_COMPUTED_STATUSES,
  VOUCHER_DISCOUNT_TYPES,
  VOUCHER_INVOICE_TYPES,
  checkVoucherValidateRateLimit,
  createVoucher,
  deleteVoucher,
  enrichVoucher,
  generateVoucherCode,
  getVoucherById,
  listAvailableVouchersForCheckout,
  listVoucherUsages,
  listVouchers,
  updateVoucher,
  validateVoucherForCheckout,
  type ListVoucherFilters,
  type VoucherComputedStatus,
  type VoucherDiscountType,
  type VoucherInvoiceType,
} from '../services/voucherService.js';

const router = Router();

const voucherIdSchema = z
  .string()
  .regex(/^vch_[a-f0-9]{16}$/, 'Format ID voucher tidak valid.');

const tarifIdSchema = z
  .string()
  .regex(/^trf_[a-f0-9]{16}$/, 'Format ID tarif tidak valid.');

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

const optionalPositiveIntSchema = z
  .union([
    z.number({ message: 'Harus berupa angka.' }).int('Harus berupa bilangan bulat.').min(1, 'Minimal 1.'),
    z.null(),
  ])
  .optional();

const createVoucherSchema = z.object({
  code: z.string().trim().max(32).optional(),
  auto_generate_code: z.boolean().optional().default(false),
  code_prefix: optionalTextSchema(12, 'Prefix kode'),
  name: z
    .string()
    .trim()
    .min(2, 'Nama voucher minimal 2 karakter.')
    .max(120, 'Nama voucher maksimal 120 karakter.'),
  description: optionalTextSchema(500, 'Deskripsi'),
  discount_type: z.enum(VOUCHER_DISCOUNT_TYPES, {
    message: 'Tipe diskon harus "fixed" atau "percentage".',
  }),
  discount_value: z
    .number({ message: 'Nilai diskon harus berupa angka.' })
    .finite('Nilai diskon harus valid.')
    .positive('Nilai diskon harus lebih besar dari 0.')
    .max(1_000_000_000, 'Nilai diskon terlalu besar.'),
  max_discount_amount: optionalPositiveIntSchema,
  min_transaction_amount: z
    .number({ message: 'Minimal transaksi harus berupa angka.' })
    .int('Minimal transaksi harus bilangan bulat.')
    .min(0, 'Minimal transaksi tidak boleh negatif.')
    .max(1_000_000_000)
    .optional()
    .default(0),
  applicable_tarif_ids: z.union([z.array(tarifIdSchema).max(50), z.null()]).optional().default(null),
  applicable_invoice_types: z
    .array(z.enum(VOUCHER_INVOICE_TYPES))
    .min(1, 'Pilih minimal satu jenis tagihan.')
    .optional()
    .default(['initial', 'renewal']),
  allowed_user_ids: z
    .union([z.array(z.string().trim().min(1).max(64)).max(200), z.null()])
    .optional()
    .default(null),
  max_total_uses: optionalPositiveIntSchema,
  max_uses_per_user: z
    .number({ message: 'Batas per user harus berupa angka.' })
    .int('Batas per user harus bilangan bulat.')
    .min(1, 'Batas per user minimal 1.')
    .max(1000)
    .optional()
    .default(1),
  valid_from: z.string().trim().optional(),
  valid_until: z.union([z.string().trim(), z.null()]).optional().default(null),
  is_public: z.boolean().optional().default(false),
  is_active: z.boolean().optional().default(true),
});

const updateVoucherSchema = z.object({
  code: z.string().trim().min(3).max(32).optional(),
  name: z
    .string()
    .trim()
    .min(2, 'Nama voucher minimal 2 karakter.')
    .max(120, 'Nama voucher maksimal 120 karakter.')
    .optional(),
  description: optionalTextSchema(500, 'Deskripsi'),
  discount_type: z.enum(VOUCHER_DISCOUNT_TYPES).optional(),
  discount_value: z.number().finite().positive().max(1_000_000_000).optional(),
  max_discount_amount: optionalPositiveIntSchema,
  min_transaction_amount: z.number().int().min(0).max(1_000_000_000).optional(),
  applicable_tarif_ids: z.union([z.array(tarifIdSchema).max(50), z.null()]).optional(),
  applicable_invoice_types: z.array(z.enum(VOUCHER_INVOICE_TYPES)).min(1).optional(),
  allowed_user_ids: z.union([z.array(z.string().trim().min(1).max(64)).max(200), z.null()]).optional(),
  max_total_uses: optionalPositiveIntSchema,
  max_uses_per_user: z.number().int().min(1).max(1000).optional(),
  valid_from: z.string().trim().optional(),
  valid_until: z.union([z.string().trim(), z.null()]).optional(),
  is_public: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

const validateVoucherSchema = z.object({
  code: z.string().trim().min(3, 'Kode voucher minimal 3 karakter.').max(32, 'Kode voucher maksimal 32 karakter.'),
  tarif_id: tarifIdSchema,
  qty: z
    .number({ message: 'Qty harus berupa angka.' })
    .int('Qty harus bilangan bulat.')
    .min(1, 'Qty minimal 1.')
    .max(36, 'Qty maksimal 36.')
    .optional()
    .default(1),
  invoice_type: z.enum(VOUCHER_INVOICE_TYPES).optional().default('initial'),
});

// ==========================================
// User Checkout Endpoints
// ==========================================

router.get('/available', async (req, res) => {
  const userId = resolveRequestUserId(req);
  const tarifIdRaw = typeof req.query.tarif_id === 'string' ? req.query.tarif_id.trim() : '';
  const tarifId = tarifIdRaw ? tarifIdSchema.parse(tarifIdRaw) : undefined;
  const qtyRaw = typeof req.query.qty === 'string' ? Number(req.query.qty) : undefined;
  const qty = qtyRaw && Number.isFinite(qtyRaw) ? Math.min(36, Math.max(1, Math.floor(qtyRaw))) : 1;
  const invTypeRaw = typeof req.query.invoice_type === 'string' ? req.query.invoice_type.trim() : '';
  const invoiceType = invTypeRaw
    ? (z.enum(VOUCHER_INVOICE_TYPES).parse(invTypeRaw) as VoucherInvoiceType)
    : 'initial';

  const items = await listAvailableVouchersForCheckout({
    userId,
    tarifId,
    qty,
    invoiceType,
  });

  res.json({
    success: true,
    data: items,
    meta: { total: items.length },
  });
});

router.post('/validate', requireWriteRole, async (req, res) => {
  const userId = resolveRequestUserId(req);
  await checkVoucherValidateRateLimit(userId);

  const payload = validateVoucherSchema.parse(req.body);
  const result = await validateVoucherForCheckout({
    code: payload.code,
    userId,
    tarifId: payload.tarif_id,
    qty: payload.qty,
    invoiceType: payload.invoice_type,
  });

  res.json({
    success: true,
    message: `Voucher ${result.voucher.code} berhasil diterapkan.`,
    data: {
      valid: true,
      voucher: {
        id: result.voucher.id,
        code: result.voucher.code,
        name: result.voucher.name,
        description: result.voucher.description,
        discount_type: result.voucher.discount_type,
        discount_value: result.voucher.discount_value,
        max_discount_amount: result.voucher.max_discount_amount,
      },
      pricing: result.pricing,
    },
  });
});

// ==========================================
// Super Admin Management Endpoints
// ==========================================

router.get('/generate-code', requireSuperAdminSession, (req, res) => {
  const prefix = typeof req.query.prefix === 'string' ? req.query.prefix : undefined;
  res.json({
    success: true,
    data: { code: generateVoucherCode(prefix) },
  });
});

router.get('/', requireSuperAdminSession, async (req, res) => {
  const filters: ListVoucherFilters = {};

  if (typeof req.query.status === 'string' && req.query.status.trim()) {
    filters.status = z.enum(VOUCHER_COMPUTED_STATUSES).parse(req.query.status.trim()) as VoucherComputedStatus;
  }
  if (typeof req.query.discount_type === 'string' && req.query.discount_type.trim()) {
    filters.discount_type = z
      .enum(VOUCHER_DISCOUNT_TYPES)
      .parse(req.query.discount_type.trim()) as VoucherDiscountType;
  }
  if (typeof req.query.search === 'string' && req.query.search.trim()) {
    filters.search = req.query.search.trim();
  }

  const result = await listVouchers(filters);
  res.json({
    success: true,
    data: result.items,
    meta: {
      total: result.items.length,
      summary: result.summary,
    },
  });
});

router.get('/:id', requireSuperAdminSession, async (req, res) => {
  const id = voucherIdSchema.parse(String(req.params.id));
  const voucher = await getVoucherById(id);
  if (!voucher) {
    res.status(404).json({ success: false, message: 'Voucher tidak ditemukan.' });
    return;
  }

  res.json({
    success: true,
    data: enrichVoucher(voucher),
  });
});

router.get('/:id/usages', requireSuperAdminSession, async (req, res) => {
  const id = voucherIdSchema.parse(String(req.params.id));
  const usages = await listVoucherUsages(id);

  res.json({
    success: true,
    data: usages,
    meta: { total: usages.length },
  });
});

router.post('/', requireSuperAdminSession, async (req, res) => {
  const payload = createVoucherSchema.parse(req.body);
  const created = await createVoucher(payload, {
    id: req.dashboardUser?.id || 'super_admin',
    username: req.dashboardUser?.username || 'super_admin',
  });

  res.status(201).json({
    success: true,
    message: `Voucher ${created.code} berhasil dibuat.`,
    data: created,
  });
});

router.patch('/:id', requireSuperAdminSession, async (req, res) => {
  const id = voucherIdSchema.parse(String(req.params.id));
  const payload = updateVoucherSchema.parse(req.body);
  const updated = await updateVoucher(id, payload, {
    id: req.dashboardUser?.id || 'super_admin',
    username: req.dashboardUser?.username || 'super_admin',
  });

  res.json({
    success: true,
    message: `Voucher ${updated.code} berhasil diperbarui.`,
    data: updated,
  });
});

router.delete('/:id', requireSuperAdminSession, async (req, res) => {
  const id = voucherIdSchema.parse(String(req.params.id));
  await deleteVoucher(id, {
    id: req.dashboardUser?.id || 'super_admin',
    username: req.dashboardUser?.username || 'super_admin',
  });

  res.json({
    success: true,
    message: 'Voucher berhasil dihapus.',
  });
});

export default router;
