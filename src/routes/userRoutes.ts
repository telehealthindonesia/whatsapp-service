import { Router } from 'express';
import { z } from 'zod';
import { requireAdminSession, revokeUserSessions } from '../services/dashboardAuth.js';
import { invalidateApiKeyCache, updateApiKeysStatusForUser } from '../services/apiKeyService.js';
import {
  USER_ROLES,
  USER_STATUSES,
  UserServiceError,
  createUser,
  deleteUser,
  getUserById,
  listUsers,
  updateUser,
  type UserRole,
  type UserStatus,
} from '../services/userService.js';

const router = Router();

// Manajemen User hanya boleh diakses oleh admin yang login di dashboard
router.use(requireAdminSession);

const userIdSchema = z
  .string()
  .regex(/^usr_[a-f0-9]{16}$/, 'Format ID user tidak valid.');

const roleSchema = z.enum(USER_ROLES);
const statusSchema = z.enum(USER_STATUSES);

const optionalUsernameSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || (val.length >= 3 && val.length <= 64), {
    message: 'Username minimal 3 karakter dan maksimal 64 karakter',
  });

const optionalPasswordSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    return val.length === 0 ? undefined : val;
  })
  .refine((val) => val === undefined || val === null || val.length >= 6, {
    message: 'Password minimal 6 karakter',
  });

const createUserSchema = z.object({
  name: z.string().trim().min(1, 'Nama wajib diisi').max(120, 'Nama maksimal 120 karakter'),
  email: z.string().trim().email('Format email tidak valid').max(180),
  username: optionalUsernameSchema,
  password: optionalPasswordSchema,
  role: roleSchema.optional().default('operator'),
  status: statusSchema.optional().default('active'),
});

const updateUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama tidak boleh kosong').max(120).optional(),
    email: z.string().trim().email('Format email tidak valid').max(180).optional(),
    username: optionalUsernameSchema,
    password: optionalPasswordSchema,
    role: roleSchema.optional(),
    status: statusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.email !== undefined ||
      data.username !== undefined ||
      data.password !== undefined ||
      data.role !== undefined ||
      data.status !== undefined,
    { message: 'Minimal satu field harus diisi untuk diperbarui.' }
  );

router.get('/', async (req, res) => {
  const statusQuery = req.query.status as string | undefined;
  const roleQuery = req.query.role as string | undefined;

  const filters: { status?: UserStatus; role?: UserRole } = {};
  if (statusQuery) filters.status = statusSchema.parse(statusQuery);
  if (roleQuery) filters.role = roleSchema.parse(roleQuery);

  const users = await listUsers(filters);
  res.json({
    success: true,
    data: users,
  });
});

router.get('/:id', async (req, res) => {
  const targetId = userIdSchema.parse(String(req.params.id));
  const user = await getUserById(targetId);
  res.json({
    success: true,
    data: user,
  });
});

router.post('/', async (req, res) => {
  const payload = createUserSchema.parse(req.body);
  const created = await createUser(payload);

  res.status(201).json({
    success: true,
    message: 'User berhasil ditambahkan.',
    data: created,
  });
});

router.patch('/:id', async (req, res) => {
  const targetId = userIdSchema.parse(String(req.params.id));
  const payload = updateUserSchema.parse(req.body);

  if (
    req.dashboardUser?.id === targetId &&
    (payload.status === 'suspend' || payload.status === 'pending' || (payload.role && payload.role !== 'admin'))
  ) {
    throw new UserServiceError(
      'Anda tidak dapat menonaktifkan atau menurunkan role akun Anda sendiri.',
      400
    );
  }

  const updated = await updateUser(targetId, payload);

  // Cabut sesi aktif user segera jika status dinonaktifkan, role berubah, atau password diubah
  if (
    payload.status === 'suspend' ||
    payload.status === 'pending' ||
    payload.role !== undefined ||
    payload.password !== undefined
  ) {
    await revokeUserSessions(targetId);
  }

  // Suspend API Key aktif milik user bila akun dinonaktifkan, atau refresh cache bila role berubah
  if (payload.status === 'suspend' || payload.status === 'pending') {
    await updateApiKeysStatusForUser(targetId, 'suspend');
  } else if (payload.role !== undefined || payload.status !== undefined) {
    invalidateApiKeyCache();
  }

  res.json({
    success: true,
    message: 'User berhasil diperbarui.',
    data: updated,
  });
});

router.delete('/:id', async (req, res) => {
  const targetId = userIdSchema.parse(String(req.params.id));
  if (req.dashboardUser?.id === targetId) {
    throw new UserServiceError('Anda tidak dapat menghapus akun Anda sendiri saat sedang login.', 400);
  }

  await deleteUser(targetId);
  await revokeUserSessions(targetId);
  await updateApiKeysStatusForUser(targetId, 'revoke');
  res.json({
    success: true,
    message: 'User berhasil dihapus.',
  });
});

export default router;
