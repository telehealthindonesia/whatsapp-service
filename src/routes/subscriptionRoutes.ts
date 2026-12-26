import { Router, type Request } from 'express';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole, requireWriteRole } from '../services/dashboardAuth.js';
import { getMidtransPublicConfig } from '../services/midtransService.js';
import {
  SUBSCRIPTION_STATUSES,
  cancelPendingSubscription,
  createSubscription,
  getSubscriptionDetail,
  hasUserClaimedTrial,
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
