import { Router } from 'express';
import { z } from 'zod';
import { requireDashboardSession, requireWriteRole } from '../services/dashboardAuth.js';
import {
  assertCanChatWithPeer,
  emitTypingStatus,
  getConversationMessages,
  getUserPublicKey,
  listChatContacts,
  markConversationRead,
  recordUserHeartbeat,
  registerChatStream,
  registerUserPublicKey,
  searchChatAddressBook,
  sendChatMessage,
} from '../services/chatService.js';
import {
  addGroupMembers,
  createGroup,
  deleteGroup,
  emitGroupTyping,
  getGroupDetails,
  getGroupMessages,
  leaveGroup,
  listUserGroups,
  markGroupRead,
  removeGroupMember,
  sendGroupMessage,
  updateGroupInfo,
  updateGroupMemberRole,
} from '../services/groupChatService.js';

const router = Router();

// Semua endpoint chat internal hanya untuk user yang login di dashboard
router.use(requireDashboardSession);

const peerIdSchema = z
  .string()
  .refine((val) => val === 'super_admin' || /^usr_[a-f0-9]{16}$/.test(val), {
    message: 'Format ID user tujuan tidak valid.',
  });

const ecdhPublicJwkSchema = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string().min(20).max(128),
  y: z.string().min(20).max(128),
});

const registerKeySchema = z.object({
  publicKey: ecdhPublicJwkSchema,
});

const sendMessageSchema = z.discriminatedUnion('encryptionMode', [
  z.object({
    encryptionMode: z.literal('e2ee'),
    ciphertext: z.string().min(16).max(32000),
    iv: z.string().min(12).max(64),
    senderPublicKey: ecdhPublicJwkSchema,
    recipientPublicKey: ecdhPublicJwkSchema,
  }),
  z.object({
    encryptionMode: z.literal('server_aes'),
    plaintext: z.string().trim().min(1, 'Pesan tidak boleh kosong').max(4000, 'Pesan maksimal 4000 karakter'),
  }),
]);

const typingSchema = z.object({
  isTyping: z.boolean(),
});

// Real-time Server-Sent Events stream (pesan baru, status online/offline, typing, read receipt)
router.get('/stream', (req, res) => {
  const userId = req.dashboardUser!.id;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const cleanup = registerChatStream(userId, res);
  req.on('close', cleanup);
});

// Heartbeat kehadiran online (dipanggil juga dari halaman dashboard lain)
router.post('/heartbeat', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const result = await recordUserHeartbeat(userId);
  res.json({
    success: true,
    data: result,
  });
});

// Daftar user yang sudah pernah chat dengan user saat ini (untuk sidebar)
router.get('/contacts', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const result = await listChatContacts(userId);
  res.json({
    success: true,
    data: result,
  });
});

// Cari seseorang di dalam daftar Contact milik user saat ini untuk memulai chat baru
router.get('/contacts/search', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const result = await searchChatAddressBook(userId, q || undefined);
  res.json({
    success: true,
    data: result,
  });
});

// Daftarkan / perbarui public key E2EE milik user saat ini
router.put('/keys', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const { publicKey } = registerKeySchema.parse(req.body);
  const record = await registerUserPublicKey(userId, publicKey);
  res.json({
    success: true,
    message: 'Kunci publik E2EE berhasil disimpan.',
    data: record,
  });
});

// Ambil public key E2EE milik user tertentu (hanya untuk diri sendiri, kontak, atau riwayat chat)
router.get('/keys/:userId', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const targetUserId = peerIdSchema.parse(String(req.params.userId));
  if (targetUserId !== userId) {
    await assertCanChatWithPeer(userId, targetUserId);
  }
  const record = await getUserPublicKey(targetUserId);
  res.json({
    success: true,
    data: record,
  });
});

// Ambil riwayat pesan terenkripsi dengan peer tertentu
router.get('/conversations/:peerId/messages', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const peerId = peerIdSchema.parse(String(req.params.peerId));
  const limitRaw = Number(req.query.limit || 100);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 100;

  const data = await getConversationMessages(userId, peerId, limit);
  res.json({
    success: true,
    data,
  });
});

// Kirim pesan terenkripsi ke peer tertentu
router.post('/conversations/:peerId/messages', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const peerId = peerIdSchema.parse(String(req.params.peerId));
  const payload = sendMessageSchema.parse(req.body);

  const sent = await sendChatMessage(userId, peerId, payload);
  res.status(201).json({
    success: true,
    data: sent,
  });
});

// Tandai pesan dari peer sebagai sudah dibaca
router.post('/conversations/:peerId/read', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const peerId = peerIdSchema.parse(String(req.params.peerId));
  const result = await markConversationRead(userId, peerId);

  res.json({
    success: true,
    data: result,
  });
});

// Kirim indikator sedang mengetik
router.post('/conversations/:peerId/typing', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const peerId = peerIdSchema.parse(String(req.params.peerId));
  const { isTyping } = typingSchema.parse(req.body);

  await emitTypingStatus(userId, peerId, isTyping);
  res.json({
    success: true,
  });
});

// =====================================================
// Group Chat Endpoints (Telegram-style Multi-Admin)
// =====================================================
const groupIdSchema = z
  .string()
  .regex(/^grp_[a-f0-9]{16}$/, 'Format ID grup tidak valid.');

const createGroupSchema = z.object({
  name: z.string().trim().min(1, 'Nama grup wajib diisi').max(100, 'Nama grup maksimal 100 karakter'),
  description: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ? v.trim() : null))
    .refine((v) => v === null || v === undefined || v.length <= 300, {
      message: 'Deskripsi grup maksimal 300 karakter',
    }),
  memberIds: z.array(peerIdSchema).max(100).optional().default([]),
});

const updateGroupSchema = z
  .object({
    name: z.string().trim().min(1, 'Nama grup tidak boleh kosong').max(100).optional(),
    description: z
      .union([z.string(), z.null()])
      .optional()
      .transform((v) => (v === undefined ? undefined : v ? v.trim() : null))
      .refine((v) => v === undefined || v === null || v.length <= 300, {
        message: 'Deskripsi grup maksimal 300 karakter',
      }),
  })
  .refine((d) => d.name !== undefined || d.description !== undefined, {
    message: 'Minimal nama atau deskripsi grup harus diisi.',
  });

const addGroupMembersSchema = z.object({
  memberIds: z.array(peerIdSchema).min(1, 'Pilih minimal 1 anggota untuk ditambahkan').max(100),
});

const updateMemberRoleSchema = z.object({
  role: z.enum(['admin', 'member']),
});

const sendGroupMessageSchema = z.object({
  plaintext: z.string().trim().min(1, 'Pesan tidak boleh kosong').max(4000, 'Pesan maksimal 4000 karakter'),
});

// Daftar semua grup milik user saat ini
router.get('/groups', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groups = await listUserGroups(userId);
  res.json({
    success: true,
    data: groups,
  });
});

// Buat grup baru (setiap user bisa membuat grup)
router.post('/groups', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const payload = createGroupSchema.parse(req.body);
  const created = await createGroup(userId, payload);
  res.status(201).json({
    success: true,
    message: 'Grup berhasil dibuat.',
    data: created,
  });
});

// Detail grup & daftar anggota
router.get('/groups/:groupId', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const group = await getGroupDetails(groupId, userId);
  res.json({
    success: true,
    data: group,
  });
});

// Ubah nama / deskripsi grup (khusus Admin / Owner)
router.patch('/groups/:groupId', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const payload = updateGroupSchema.parse(req.body);
  const updated = await updateGroupInfo(groupId, userId, payload);
  res.json({
    success: true,
    message: 'Info grup berhasil diperbarui.',
    data: updated,
  });
});

// Hapus grup (khusus Owner)
router.delete('/groups/:groupId', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  await deleteGroup(groupId, userId);
  res.json({
    success: true,
    message: 'Grup berhasil dihapus.',
  });
});

// Tambahkan anggota baru ke grup (khusus Admin / Owner)
router.post('/groups/:groupId/members', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const { memberIds } = addGroupMembersSchema.parse(req.body);
  const result = await addGroupMembers(groupId, userId, memberIds);
  res.status(201).json({
    success: true,
    message: `${result.addedUserIds.length} anggota berhasil ditambahkan.`,
    data: result.group,
  });
});

// Jadikan anggota sebagai Admin atau cabut status Admin (multi-admin)
router.patch('/groups/:groupId/members/:memberId/role', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const memberId = peerIdSchema.parse(String(req.params.memberId));
  const { role } = updateMemberRoleSchema.parse(req.body);
  const updated = await updateGroupMemberRole(groupId, userId, memberId, role);
  res.json({
    success: true,
    message: role === 'admin' ? 'Anggota berhasil dijadikan Admin grup.' : 'Status Admin berhasil dicabut.',
    data: updated,
  });
});

// Keluarkan anggota dari grup (khusus Admin / Owner)
router.delete('/groups/:groupId/members/:memberId', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const memberId = peerIdSchema.parse(String(req.params.memberId));
  const updated = await removeGroupMember(groupId, userId, memberId);
  res.json({
    success: true,
    message: 'Anggota berhasil dikeluarkan dari grup.',
    data: updated,
  });
});

// Keluar dari grup
router.post('/groups/:groupId/leave', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const result = await leaveGroup(groupId, userId);
  res.json({
    success: true,
    message: result.deleted ? 'Anda keluar dan grup dihapus karena tidak ada anggota tersisa.' : 'Anda telah keluar dari grup.',
    data: result,
  });
});

// Riwayat pesan grup terenkripsi
router.get('/groups/:groupId/messages', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const limitRaw = Number(req.query.limit || 120);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 120;
  const data = await getGroupMessages(groupId, userId, limit);
  res.json({
    success: true,
    data,
  });
});

// Kirim pesan terenkripsi ke grup
router.post('/groups/:groupId/messages', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const { plaintext } = sendGroupMessageSchema.parse(req.body);
  const sent = await sendGroupMessage(groupId, userId, plaintext);
  res.status(201).json({
    success: true,
    data: sent,
  });
});

// Tandai pesan grup sudah dibaca
router.post('/groups/:groupId/read', async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  await markGroupRead(groupId, userId);
  res.json({ success: true });
});

// Indikator sedang mengetik di grup
router.post('/groups/:groupId/typing', requireWriteRole, async (req, res) => {
  const userId = req.dashboardUser!.id;
  const groupId = groupIdSchema.parse(String(req.params.groupId));
  const { isTyping } = typingSchema.parse(req.body);
  await emitGroupTyping(groupId, userId, isTyping);
  res.json({ success: true });
});

export default router;
