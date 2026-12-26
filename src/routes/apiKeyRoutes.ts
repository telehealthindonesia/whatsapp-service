import { Router, type Request } from 'express';
import { z } from 'zod';
import { isAdminRole, requireDashboardSession, requireWriteRole } from '../services/dashboardAuth.js';
import { assertSafeExternalUrl } from '../utils/urlSecurity.js';
import { assertCanCreateApiKey } from '../services/quotaService.js';
import {
  API_KEY_STATUSES,
  createApiKey,
  deleteApiKey,
  getApiKeyById,
  listApiKeys,
  rotateApiKey,
  updateApiKey,
  type ApiKeyActor,
  type ApiKeyStatus,
} from '../services/apiKeyService.js';

const router = Router();

// Setiap user yang login di dashboard dapat membuat dan mengelola API Key miliknya sendiri.
// User dengan role 'admin' dapat melihat dan mengelola API Key milik semua user.
router.use(requireDashboardSession);

function getActor(req: Request): ApiKeyActor {
  const user = req.dashboardUser!;
  return {
    userId: user.id,
    isAdmin: isAdminRole(user.role),
  };
}

const apiKeyIdSchema = z
  .string()
  .regex(/^ak_[a-f0-9]{16}$/, 'Format ID API Key tidak valid.');

const statusSchema = z.enum(API_KEY_STATUSES);

const optionalCallbackUrlSchema = z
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
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'callback_url harus berupa URL http:// atau https:// yang valid' }
  );

const validToSchema = z
  .union([z.string().trim().min(1, 'valid_to wajib diisi'), z.number().finite()])
  .refine((val) => !Number.isNaN(new Date(val).getTime()), {
    message: 'Format valid_to tidak valid. Gunakan format ISO-8601 (contoh: 2027-12-31T23:59:59.000Z)',
  })
  .transform((val) => new Date(val).toISOString());

const optionalWebhookSecretSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || (val.length >= 8 && val.length <= 128), {
    message: 'webhook_secret minimal 8 karakter dan maksimal 128 karakter',
  });

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'Nama API wajib diisi').max(120, 'Nama API maksimal 120 karakter'),
  callback_url: optionalCallbackUrlSchema,
  webhook_secret: optionalWebhookSecretSchema,
  valid_to: validToSchema,
  status: statusSchema.optional().default('active'),
});

const updateApiKeySchema = z
  .object({
    name: z.string().trim().min(1, 'Nama API tidak boleh kosong').max(120).optional(),
    callback_url: optionalCallbackUrlSchema,
    webhook_secret: optionalWebhookSecretSchema,
    valid_to: validToSchema.optional(),
    status: statusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.callback_url !== undefined ||
      data.webhook_secret !== undefined ||
      data.valid_to !== undefined ||
      data.status !== undefined,
    { message: 'Minimal satu field harus diisi untuk diperbarui.' }
  );

const rotateApiKeySchema = z
  .object({
    valid_to: validToSchema.optional(),
  })
  .optional();

router.get('/', async (req, res) => {
  const actor = getActor(req);
  const statusQuery = req.query.status as string | undefined;
  const scopeQuery = req.query.scope as string | undefined;
  const userIdQuery = req.query.user_id as string | undefined;

  let statusFilter: ApiKeyStatus | undefined;
  if (statusQuery) {
    statusFilter = statusSchema.parse(statusQuery);
  }

  let effectiveUserId: string | undefined;
  if (!actor.isAdmin) {
    // Non-admin hanya boleh melihat API Key miliknya sendiri
    effectiveUserId = actor.userId;
  } else if (scopeQuery === 'mine') {
    effectiveUserId = actor.userId;
  } else if (userIdQuery && userIdQuery.trim()) {
    effectiveUserId = userIdQuery.trim();
  }

  const keys = await listApiKeys({
    status: statusFilter,
    userId: effectiveUserId,
  });

  res.json({
    success: true,
    data: keys,
  });
});

router.get('/:id', async (req, res) => {
  const id = apiKeyIdSchema.parse(String(req.params.id));
  const record = await getApiKeyById(id, getActor(req));
  res.json({
    success: true,
    data: record,
  });
});

router.post('/', requireWriteRole, async (req, res) => {
  const user = req.dashboardUser!;
  const payload = createApiKeySchema.parse(req.body);
  if (payload.status === 'active') {
    await assertCanCreateApiKey(user.id);
  }
  if (payload.callback_url) {
    await assertSafeExternalUrl(payload.callback_url);
  }
  const { record, api_key } = await createApiKey({
    ...payload,
    user_id: user.id,
    user_name: user.name,
    user_email: user.email,
  });

  res.status(201).json({
    success: true,
    message: 'API Key berhasil dibuat. Simpan api_key sekarang karena hanya ditampilkan sekali.',
    data: {
      ...record,
      api_key,
    },
  });
});

router.patch('/:id', requireWriteRole, async (req, res) => {
  const id = apiKeyIdSchema.parse(String(req.params.id));
  const payload = updateApiKeySchema.parse(req.body);
  if (payload.callback_url) {
    await assertSafeExternalUrl(payload.callback_url);
  }
  const updated = await updateApiKey(id, payload, getActor(req));

  res.json({
    success: true,
    message: 'API Key berhasil diperbarui.',
    data: updated,
  });
});

router.post('/:id/rotate', requireWriteRole, async (req, res) => {
  const id = apiKeyIdSchema.parse(String(req.params.id));
  const payload = rotateApiKeySchema.parse(req.body ?? {});
  const { record, api_key } = await rotateApiKey(id, payload, getActor(req));

  res.json({
    success: true,
    message: 'API Key berhasil dirotasi. API Key lama langsung tidak berlaku; simpan api_key baru sekarang.',
    data: {
      ...record,
      api_key,
    },
  });
});

router.delete('/:id', requireWriteRole, async (req, res) => {
  const id = apiKeyIdSchema.parse(String(req.params.id));
  await deleteApiKey(id, getActor(req));
  res.json({
    success: true,
    message: 'API Key berhasil dihapus.',
  });
});

export default router;
