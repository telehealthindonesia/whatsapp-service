import { Router, type Request } from 'express';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole, requireSuperAdminSession, requireWriteRole } from '../services/dashboardAuth.js';
import { getMidtransPublicConfig } from '../services/midtransService.js';
import {
  SUBSCRIPTION_STATUSES,
  adminChangeSubscriptionStatus,
  adminCreateSubscription,
  adminDeleteSubscription,
  adminExtendSubscription,
  adminMarkInvoicePaid,
  adminUpdateSubscription,
  cancelPendingSubscription,
  createSubscription,
  getAdminSubscriptionDetail,
  getSubscriptionDetail,
  hasUserClaimedTrial,
  listAllSubscriptionsForAdmin,
  listSubscriptions,
  renewSubscription,
  updateSubscription,
  type SubscriptionActor,
  type SubscriptionStatus,
} from '../services/subscriptionService.js';
import { getUserQuotaSummary } from '../services/quotaService.js';

const router = Router();

const subIdSchema = z
  .string()
  .regex(/^sub_[a-f0-9]{16}$/, 'Format ID langganan tidak valid.');

const invIdSchema = z
  .string()
  .regex(/^inv_[a-f0-9]{16}$/, 'Format ID invoice tidak valid.');

const userIdSchema = z
  .string()
  .regex(/^usr_[a-f0-9]{16}$/, 'Format ID user tidak valid.');

const tarifIdSchema = z
  .string()
  .regex(/^trf_[a-f0-9]{16}$/, 'Format ID tarif tidak valid.');

const optionalPhoneSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  });

const optionalVoucherCodeSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim().toUpperCase();
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || val.length <= 32, {
    message: 'Kode voucher maksimal 32 karakter.',
  });

const createSubscriptionSchema = z.object({
  nama_langganan: z
    .string()
    .trim()
    .min(2, 'Nama langganan minimal 2 karakter.')
    .max(120, 'Nama langganan maksimal 120 karakter.'),
  tarif_id: tarifIdSchema,
  qty: z
    .number({ message: 'Qty harus berupa angka.' })
    .int('Qty harus berupa bilangan bulat.')
    .min(1, 'Qty minimal 1.')
    .max(36, 'Qty maksimal 36.')
    .optional()
    .default(1),
  notify_phone: optionalPhoneSchema,
  use_trial: z.boolean().optional().default(false),
  voucher_code: optionalVoucherCodeSchema,
});

const updateSubscriptionSchema = z
  .object({
    nama_langganan: z
      .string()
      .trim()
      .min(2, 'Nama langganan minimal 2 karakter.')
      .max(120, 'Nama langganan maksimal 120 karakter.')
      .optional(),
    notify_phone: optionalPhoneSchema,
  })
  .refine((data) => data.nama_langganan !== undefined || data.notify_phone !== undefined, {
    message: 'Minimal satu field harus diisi untuk diperbarui.',
  });

const renewSubscriptionSchema = z.object({
  tarif_id: tarifIdSchema.optional(),
  qty: z
    .number({ message: 'Qty harus berupa angka.' })
    .int('Qty harus berupa bilangan bulat.')
    .min(1, 'Qty minimal 1.')
    .max(36, 'Qty maksimal 36.'),
  replace_pending_invoice: z.boolean().optional().default(false),
  voucher_code: optionalVoucherCodeSchema,
});

const optionalDateStringSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  });

const adminCreateSubscriptionSchema = z.object({
  user_id: userIdSchema,
  nama_langganan: z
    .string()
    .trim()
    .min(2, 'Nama langganan minimal 2 karakter.')
    .max(120, 'Nama langganan maksimal 120 karakter.'),
  tarif_id: tarifIdSchema,
  qty: z
    .number({ message: 'Qty harus berupa angka.' })
    .int('Qty harus berupa bilangan bulat.')
    .min(1, 'Qty minimal 1.')
    .max(36, 'Qty maksimal 36.')
    .optional()
    .default(1),
  mode: z.enum(['activate_manual', 'trial', 'invoice_midtrans']).default('activate_manual'),
  mark_as_free: z.boolean().optional().default(false),
  start_periode: optionalDateStringSchema,
  end_periode: optionalDateStringSchema,
  notify_phone: optionalPhoneSchema,
});

const adminUpdateSubscriptionSchema = z
  .object({
    nama_langganan: z
      .string()
      .trim()
      .min(2, 'Nama langganan minimal 2 karakter.')
      .max(120, 'Nama langganan maksimal 120 karakter.')
      .optional(),
    tarif_id: tarifIdSchema.optional(),
    status: z.enum(SUBSCRIPTION_STATUSES).optional(),
    start_periode: optionalDateStringSchema,
    end_periode: optionalDateStringSchema,
    notify_phone: optionalPhoneSchema,
  })
  .refine(
    (data) =>
      data.nama_langganan !== undefined ||
      data.tarif_id !== undefined ||
      data.status !== undefined ||
      data.start_periode !== undefined ||
      data.end_periode !== undefined ||
      data.notify_phone !== undefined,
    { message: 'Minimal satu field harus diisi untuk diperbarui.' }
  );

const adminExtendSubscriptionSchema = z
  .object({
    qty: z
      .number({ message: 'Qty harus berupa angka.' })
      .int('Qty harus berupa bilangan bulat.')
      .min(1, 'Qty minimal 1.')
      .max(36, 'Qty maksimal 36.')
      .optional(),
    days: z
      .number({ message: 'Jumlah hari harus berupa angka.' })
      .int('Jumlah hari harus berupa bilangan bulat.')
      .min(1, 'Minimal 1 hari.')
      .max(1825, 'Maksimal 1825 hari.')
      .optional(),
    tarif_id: tarifIdSchema.optional(),
    create_invoice: z.boolean().optional().default(true),
    mark_as_free: z.boolean().optional().default(false),
  })
  .refine((data) => data.qty !== undefined || data.days !== undefined, {
    message: 'Isi qty periode atau jumlah hari perpanjangan.',
  });

const adminChangeStatusSchema = z.object({
  status: z.enum(SUBSCRIPTION_STATUSES),
  mark_pending_invoice_paid: z.boolean().optional().default(false),
});

function buildActor(req: Request): SubscriptionActor {
  const userId = resolveRequestUserId(req);
  const role = req.dashboardUser?.role;
  return {
    id: userId,
    name: req.dashboardUser?.name || req.dashboardUser?.username || 'User',
    username: req.dashboardUser?.username || userId,
    email: req.dashboardUser?.email ?? null,
    isAdmin: isAdminRole(role),
    isSuperAdmin: role === 'super_admin',
  };
}

router.get('/', async (req, res) => {
  const actor = buildActor(req);
  const scope = req.query.scope === 'all' && actor.isAdmin ? 'all' : 'mine';
  const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const status = statusRaw
    ? (z.enum(SUBSCRIPTION_STATUSES).parse(statusRaw) as SubscriptionStatus)
    : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

  const [items, trialClaimed] = await Promise.all([
    listSubscriptions({
      userId: actor.id,
      isAdmin: actor.isAdmin,
      scope,
      status,
      search,
    }),
    actor.isSuperAdmin ? Promise.resolve(false) : hasUserClaimedTrial(actor.id).catch(() => false),
  ]);

  res.json({
    success: true,
    data: items,
    meta: {
      total: items.length,
      scope,
      can_write: req.dashboardUser?.role !== 'viewer',
      can_view_all: actor.isAdmin,
      trial_eligible: actor.isSuperAdmin || !trialClaimed,
      midtrans: getMidtransPublicConfig(),
    },
  });
});

router.get('/quota', async (req, res) => {
  const actor = buildActor(req);
  const summary = await getUserQuotaSummary(actor.id);

  res.json({
    success: true,
    data: summary,
  });
});

// ============================================================================
// SUPER ADMIN SUBSCRIPTION MANAGEMENT ROUTES
// ============================================================================

router.get('/admin/list', requireSuperAdminSession, async (req, res) => {
  const userIdRaw = typeof req.query.user_id === 'string' ? req.query.user_id.trim() : '';
  const tarifIdRaw = typeof req.query.tarif_id === 'string' ? req.query.tarif_id.trim() : '';
  const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

  const status = statusRaw
    ? (z.enum(SUBSCRIPTION_STATUSES).parse(statusRaw) as SubscriptionStatus)
    : undefined;
  const tarifId = tarifIdRaw ? tarifIdSchema.parse(tarifIdRaw) : undefined;

  const { items, summary } = await listAllSubscriptionsForAdmin({
    userId: userIdRaw || undefined,
    tarifId,
    status,
    search,
  });

  res.json({
    success: true,
    data: items,
    meta: {
      total: items.length,
      summary,
    },
  });
});

router.get('/admin/:id', requireSuperAdminSession, async (req, res) => {
  const id = subIdSchema.parse(String(req.params.id));
  const detail = await getAdminSubscriptionDetail(id);

  res.json({
    success: true,
    data: detail,
  });
});

router.post('/admin', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const payload = adminCreateSubscriptionSchema.parse(req.body);
  const result = await adminCreateSubscription(payload, actor);

  res.status(201).json({
    success: true,
    message:
      payload.mode === 'trial'
        ? 'Langganan Free Trial berhasil dibuat untuk user.'
        : payload.mode === 'activate_manual'
          ? 'Langganan berhasil dibuat dan langsung diaktifkan untuk user.'
          : 'Langganan & invoice Midtrans berhasil diterbitkan untuk user.',
    data: result,
  });
});

router.patch('/admin/:id', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const payload = adminUpdateSubscriptionSchema.parse(req.body);
  const updated = await adminUpdateSubscription(id, payload, actor);

  res.json({
    success: true,
    message: 'Data langganan user berhasil diperbarui.',
    data: updated,
  });
});

router.post('/admin/:id/extend', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const payload = adminExtendSubscriptionSchema.parse(req.body);
  const result = await adminExtendSubscription(id, payload, actor);

  res.json({
    success: true,
    message: 'Masa aktif langganan user berhasil diperpanjang.',
    data: result,
  });
});

router.post('/admin/:id/status', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const payload = adminChangeStatusSchema.parse(req.body);
  const updated = await adminChangeSubscriptionStatus(
    id,
    payload.status,
    { mark_pending_invoice_paid: payload.mark_pending_invoice_paid },
    actor
  );

  res.json({
    success: true,
    message: `Status langganan berhasil diubah menjadi "${payload.status}".`,
    data: updated,
  });
});

router.delete('/admin/:id', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const force = req.query.force === 'true' || req.query.force === '1';
  const result = await adminDeleteSubscription(id, { force }, actor);

  res.json({
    success: true,
    message: `Langganan beserta ${result.deleted_invoices} invoice terkait berhasil dihapus.`,
    data: result,
  });
});

router.post('/admin/invoices/:invoiceId/mark-paid', requireSuperAdminSession, async (req, res) => {
  const actor = buildActor(req);
  const invoiceId = invIdSchema.parse(String(req.params.invoiceId));
  const result = await adminMarkInvoicePaid(invoiceId, actor);

  res.json({
    success: true,
    message: 'Invoice berhasil ditandai lunas dan langganan telah diaktifkan/diperpanjang.',
    data: result,
  });
});

router.get('/:id', async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const detail = await getSubscriptionDetail(id, {
    userId: actor.id,
    isAdmin: actor.isAdmin,
  });

  res.json({
    success: true,
    data: detail,
  });
});

router.post('/', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const payload = createSubscriptionSchema.parse(req.body);
  const result = await createSubscription(payload, actor);

  res.status(201).json({
    success: true,
    message:
      result.subscription.status === 'trial'
        ? 'Free Trial berhasil diaktifkan! Langganan langsung aktif tanpa pembayaran.'
        : result.subscription.status === 'active'
          ? 'Langganan gratis berhasil dibuat dan langsung aktif.'
          : 'Langganan berhasil dibuat dan invoice telah diterbitkan.',
    data: result,
  });
});

router.patch('/:id', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const payload = updateSubscriptionSchema.parse(req.body);
  const updated = await updateSubscription(id, payload, actor);

  res.json({
    success: true,
    message: 'Data langganan berhasil diperbarui.',
    data: updated,
  });
});

router.post('/:id/renew', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const payload = renewSubscriptionSchema.parse(req.body);
  const result = await renewSubscription(id, payload, actor);

  res.status(201).json({
    success: true,
    message:
      result.invoice.status === 'paid'
        ? 'Perpanjangan langganan gratis berhasil dan langsung aktif.'
        : 'Invoice perpanjangan berhasil diterbitkan.',
    data: result,
  });
});

router.post('/:id/cancel', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = subIdSchema.parse(String(req.params.id));
  const cancelled = await cancelPendingSubscription(id, actor);

  res.json({
    success: true,
    message: 'Langganan berhasil dibatalkan.',
    data: cancelled,
  });
});

export default router;
