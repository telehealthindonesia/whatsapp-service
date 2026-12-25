import { Router } from 'express';
import { z } from 'zod';
import { requireDashboardSession } from '../services/dashboardAuth.js';
import {
  API_KEY_STATUSES,
  createApiKey,
  deleteApiKey,
  getApiKeyById,
  listApiKeys,
  rotateApiKey,
  updateApiKey,
  type ApiKeyStatus,
} from '../services/apiKeyService.js';

const router = Router();

// Manajemen API Key hanya boleh dilakukan melalui sesi login dashboard
router.use(requireDashboardSession);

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

const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'Nama API wajib diisi').max(120, 'Nama API maksimal 120 karakter'),
  callback_url: optionalCallbackUrlSchema,
  valid_to: validToSchema,
  status: statusSchema.optional().default('active'),
});

const updateApiKeySchema = z
  .object({
    name: z.string().trim().min(1, 'Nama API tidak boleh kosong').max(120).optional(),
    callback_url: optionalCallbackUrlSchema,
    valid_to: validToSchema.optional(),
    status: statusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.callback_url !== undefined ||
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
  const statusQuery = req.query.status as string | undefined;
  let statusFilter: ApiKeyStatus | undefined;

  if (statusQuery) {
    statusFilter = statusSchema.parse(statusQuery);
  }

  const keys = await listApiKeys(statusFilter);
  res.json({
    success: true,
    data: keys,
  });
});

router.get('/:id', async (req, res) => {
  const record = await getApiKeyById(String(req.params.id));
  res.json({
    success: true,
    data: record,
  });
});

router.post('/', async (req, res) => {
  const payload = createApiKeySchema.parse(req.body);
  const { record, api_key } = await createApiKey(payload);

  res.status(201).json({
    success: true,
    message: 'API Key berhasil dibuat. Simpan api_key sekarang karena hanya ditampilkan sekali.',
    data: {
      ...record,
      api_key,
    },
  });
});

router.patch('/:id', async (req, res) => {
  const payload = updateApiKeySchema.parse(req.body);
  const updated = await updateApiKey(String(req.params.id), payload);

  res.json({
    success: true,
    message: 'API Key berhasil diperbarui.',
    data: updated,
  });
});

router.post('/:id/rotate', async (req, res) => {
  const payload = rotateApiKeySchema.parse(req.body ?? {});
  const { record, api_key } = await rotateApiKey(String(req.params.id), payload);

  res.json({
    success: true,
    message: 'API Key berhasil dirotasi. API Key lama langsung tidak berlaku; simpan api_key baru sekarang.',
    data: {
      ...record,
      api_key,
    },
  });
});

router.delete('/:id', async (req, res) => {
  await deleteApiKey(String(req.params.id));
  res.json({
    success: true,
    message: 'API Key berhasil dihapus.',
  });
});

export default router;
