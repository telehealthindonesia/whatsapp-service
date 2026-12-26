import crypto, { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../config/env.js';
import { getFirebaseDatabase } from './firebaseDb.js';
import { logger } from '../utils/logger.js';

let cachedGoogleOAuthClient: { clientId: string; client: OAuth2Client } | null = null;

function getGoogleOAuthClient(clientId: string): OAuth2Client {
  if (cachedGoogleOAuthClient && cachedGoogleOAuthClient.clientId === clientId) {
    return cachedGoogleOAuthClient.client;
  }
  const client = new OAuth2Client(clientId);
  cachedGoogleOAuthClient = { clientId, client };
  return client;
}

export const USER_ROLES = ['admin', 'operator', 'viewer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ['active', 'pending', 'suspend'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export interface StoredUserRecord {
  id: string;
  name: string;
  email: string;
  username: string | null;
  password_hash: string | null;
  password_salt: string | null;
  google_sub: string | null;
  avatar_url: string | null;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface PublicUserRecord {
  id: string;
  name: string;
  email: string;
  username: string | null;
  has_password: boolean;
  google_linked: boolean;
  avatar_url: string | null;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface CreateUserInput {
  name: string;
  email: string;
  username?: string | null;
  password?: string | null;
  role?: UserRole;
  status?: UserStatus;
}

export interface UpdateUserInput {
  name?: string;
  email?: string;
  username?: string | null;
  password?: string | null;
  role?: UserRole;
  status?: UserStatus;
}

export interface GoogleTokenPayload {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
}

export class UserServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'UserServiceError';
  }
}

const USERS_PATH = 'whatsapp/users';
const USER_EMAIL_INDEX_PATH = 'whatsapp/userEmailIndex';
const USER_USERNAME_INDEX_PATH = 'whatsapp/userUsernameIndex';

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new UserServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Manajemen user dinamis memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function encodeIndexKey(value: string): string {
  return Buffer.from(value.trim().toLowerCase(), 'utf8').toString('base64url');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeUsername(username?: string | null): string | null {
  if (!username) return null;
  const trimmed = username.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function generateUserId(): string {
  return `usr_${crypto.randomBytes(8).toString('hex')}`;
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function toPublicUser(record: StoredUserRecord): PublicUserRecord {
  return {
    id: record.id,
    name: record.name,
    email: record.email,
    username: record.username ?? null,
    has_password: Boolean(record.password_hash),
    google_linked: Boolean(record.google_sub),
    avatar_url: record.avatar_url ?? null,
    role: record.role,
    status: record.status,
    created_at: record.created_at,
    updated_at: record.updated_at,
    last_login_at: record.last_login_at ?? null,
  };
}

function normalizeStoredRecord(id: string, val: Partial<StoredUserRecord>): StoredUserRecord {
  return {
    id: val.id || id,
    name: val.name || 'Unnamed User',
    email: normalizeEmail(val.email || ''),
    username: val.username ?? null,
    password_hash: val.password_hash ?? null,
    password_salt: val.password_salt ?? null,
    google_sub: val.google_sub ?? null,
    avatar_url: val.avatar_url ?? null,
    role: USER_ROLES.includes(val.role as UserRole) ? (val.role as UserRole) : 'operator',
    status: USER_STATUSES.includes(val.status as UserStatus) ? (val.status as UserStatus) : 'pending',
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || new Date(0).toISOString(),
    last_login_at: val.last_login_at ?? null,
  };
}

export async function listUsers(filters?: {
  status?: UserStatus;
  role?: UserRole;
}): Promise<PublicUserRecord[]> {
  const db = requireDb();
  const snapshot = await db.ref(USERS_PATH).get();
  const items: PublicUserRecord[] = [];

  snapshot.forEach((child) => {
    const val = child.val() as Partial<StoredUserRecord> | null;
    if (!val || !child.key) return;
    const record = normalizeStoredRecord(child.key, val);
    if (filters?.status && record.status !== filters.status) return;
    if (filters?.role && record.role !== filters.role) return;
    items.push(toPublicUser(record));
  });

  items.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return items;
}

export async function getUserById(id: string): Promise<PublicUserRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${USERS_PATH}/${id}`).get();
  const val = snapshot.val() as Partial<StoredUserRecord> | null;
  if (!val) {
    throw new UserServiceError('User tidak ditemukan.', 404);
  }
  return toPublicUser(normalizeStoredRecord(id, val));
}

async function findStoredUserByEmail(email: string): Promise<StoredUserRecord | null> {
  const db = getFirebaseDatabase();
  if (!db) return null;

  const normalized = normalizeEmail(email);
  const indexSnap = await db.ref(`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(normalized)}`).get();
  const userId = indexSnap.val() as string | null;
  if (!userId) return null;

  const userSnap = await db.ref(`${USERS_PATH}/${userId}`).get();
  const val = userSnap.val() as Partial<StoredUserRecord> | null;
  if (!val) return null;
  return normalizeStoredRecord(userId, val);
}

async function findStoredUserByUsername(username: string): Promise<StoredUserRecord | null> {
  const db = getFirebaseDatabase();
  if (!db) return null;

  const normalized = normalizeUsername(username);
  if (!normalized) return null;

  const indexSnap = await db.ref(`${USER_USERNAME_INDEX_PATH}/${encodeIndexKey(normalized)}`).get();
  const userId = indexSnap.val() as string | null;
  if (!userId) return null;

  const userSnap = await db.ref(`${USERS_PATH}/${userId}`).get();
  const val = userSnap.val() as Partial<StoredUserRecord> | null;
  if (!val) return null;
  return normalizeStoredRecord(userId, val);
}

export async function createUser(input: CreateUserInput): Promise<PublicUserRecord> {
  const db = requireDb();
  const email = normalizeEmail(input.email);
  const username = normalizeUsername(input.username);

  const existingEmail = await findStoredUserByEmail(email);
  if (existingEmail) {
    throw new UserServiceError('Email sudah terdaftar pada user lain.', 409);
  }

  if (username) {
    const existingUsername = await findStoredUserByUsername(username);
    if (existingUsername) {
      throw new UserServiceError('Username sudah digunakan oleh user lain.', 409);
    }
  }

  let passwordSalt: string | null = null;
  let passwordHash: string | null = null;
  if (input.password && input.password.length > 0) {
    passwordSalt = randomBytes(16).toString('hex');
    passwordHash = hashPassword(input.password, passwordSalt);
  }

  const id = generateUserId();
  const nowIso = new Date().toISOString();

  const record: StoredUserRecord = {
    id,
    name: input.name.trim(),
    email,
    username,
    password_hash: passwordHash,
    password_salt: passwordSalt,
    google_sub: null,
    avatar_url: null,
    role: input.role ?? 'operator',
    status: input.status ?? 'active',
    created_at: nowIso,
    updated_at: nowIso,
    last_login_at: null,
  };

  const updates: Record<string, unknown> = {
    [`${USERS_PATH}/${id}`]: record,
    [`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(email)}`]: id,
  };

  if (username) {
    updates[`${USER_USERNAME_INDEX_PATH}/${encodeIndexKey(username)}`] = id;
  }

  await db.ref().update(updates);
  logger.info({ userId: id, email, role: record.role, status: record.status }, 'Dynamic user created');

  return toPublicUser(record);
}

export async function updateUser(id: string, input: UpdateUserInput): Promise<PublicUserRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${USERS_PATH}/${id}`).get();
  const existingVal = snapshot.val() as Partial<StoredUserRecord> | null;

  if (!existingVal) {
    throw new UserServiceError('User tidak ditemukan.', 404);
  }

  const existing = normalizeStoredRecord(id, existingVal);
  const nextEmail = input.email !== undefined ? normalizeEmail(input.email) : existing.email;
  const nextUsername =
    input.username !== undefined ? normalizeUsername(input.username) : existing.username;

  if (nextEmail !== existing.email) {
    const conflict = await findStoredUserByEmail(nextEmail);
    if (conflict && conflict.id !== id) {
      throw new UserServiceError('Email sudah terdaftar pada user lain.', 409);
    }
  }

  if (nextUsername && nextUsername !== existing.username) {
    const conflict = await findStoredUserByUsername(nextUsername);
    if (conflict && conflict.id !== id) {
      throw new UserServiceError('Username sudah digunakan oleh user lain.', 409);
    }
  }

  let passwordSalt = existing.password_salt;
  let passwordHash = existing.password_hash;
  if (input.password !== undefined) {
    if (input.password && input.password.length > 0) {
      passwordSalt = randomBytes(16).toString('hex');
      passwordHash = hashPassword(input.password, passwordSalt);
    } else if (input.password === null) {
      passwordSalt = null;
      passwordHash = null;
    }
  }

  const updated: StoredUserRecord = {
    ...existing,
    name: input.name !== undefined ? input.name.trim() : existing.name,
    email: nextEmail,
    username: nextUsername,
    password_salt: passwordSalt,
    password_hash: passwordHash,
    role: input.role !== undefined ? input.role : existing.role,
    status: input.status !== undefined ? input.status : existing.status,
    updated_at: new Date().toISOString(),
  };

  const updates: Record<string, unknown> = {
    [`${USERS_PATH}/${id}`]: updated,
  };

  if (nextEmail !== existing.email) {
    updates[`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(existing.email)}`] = null;
    updates[`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(nextEmail)}`] = id;
  }

  if (nextUsername !== existing.username) {
    if (existing.username) {
      updates[`${USER_USERNAME_INDEX_PATH}/${encodeIndexKey(existing.username)}`] = null;
    }
    if (nextUsername) {
      updates[`${USER_USERNAME_INDEX_PATH}/${encodeIndexKey(nextUsername)}`] = id;
    }
  }

  await db.ref().update(updates);
  logger.info({ userId: id, email: updated.email, role: updated.role, status: updated.status }, 'Dynamic user updated');

  return toPublicUser(updated);
}

export async function deleteUser(id: string): Promise<void> {
  const db = requireDb();
  const snapshot = await db.ref(`${USERS_PATH}/${id}`).get();
  const existingVal = snapshot.val() as Partial<StoredUserRecord> | null;

  if (!existingVal) {
    throw new UserServiceError('User tidak ditemukan.', 404);
  }

  const existing = normalizeStoredRecord(id, existingVal);
  const updates: Record<string, unknown> = {
    [`${USERS_PATH}/${id}`]: null,
    [`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(existing.email)}`]: null,
  };

  if (existing.username) {
    updates[`${USER_USERNAME_INDEX_PATH}/${encodeIndexKey(existing.username)}`] = null;
  }

  await db.ref().update(updates);
  logger.info({ userId: id, email: existing.email }, 'Dynamic user deleted');
}

export async function authenticateLocalDbUser(
  identifier: string,
  password: string
): Promise<PublicUserRecord | null> {
  const db = getFirebaseDatabase();
  if (!db) return null;

  const trimmed = identifier.trim().toLowerCase();
  const user = trimmed.includes('@')
    ? await findStoredUserByEmail(trimmed)
    : await findStoredUserByUsername(trimmed);

  if (!user || !user.password_hash || !user.password_salt) {
    return null;
  }

  const candidateHash = hashPassword(password, user.password_salt);
  if (!safeCompare(candidateHash, user.password_hash)) {
    return null;
  }

  if (user.status === 'pending') {
    throw new UserServiceError('Akun Anda masih menunggu persetujuan admin (pending).', 403);
  }
  if (user.status === 'suspend') {
    throw new UserServiceError('Akun Anda sedang ditangguhkan (suspend). Hubungi admin.', 403);
  }

  const nowIso = new Date().toISOString();
  await db.ref(`${USERS_PATH}/${user.id}`).update({
    last_login_at: nowIso,
    updated_at: nowIso,
  });

  return toPublicUser({ ...user, last_login_at: nowIso, updated_at: nowIso });
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleTokenPayload> {
  if (!config.google.clientId) {
    throw new UserServiceError(
      'Login Google belum dikonfigurasi di server (GOOGLE_CLIENT_ID kosong).',
      503
    );
  }

  try {
    const client = getGoogleOAuthClient(config.google.clientId);
    const ticket = await client.verifyIdToken({
      idToken,
      audience: config.google.clientId,
    });

    const payload = ticket.getPayload();
    if (!payload) {
      throw new UserServiceError('Payload token Google tidak valid.', 401);
    }

    const { iss, sub, email, email_verified: emailVerified, exp, name, picture } = payload;

    if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
      throw new UserServiceError('Issuer token Google tidak valid.', 401);
    }

    if (!sub || !email || !emailVerified) {
      throw new UserServiceError('Akun Google harus memiliki email yang terverifikasi.', 401);
    }

    if (!exp || exp * 1000 <= Date.now()) {
      throw new UserServiceError('Token Google sudah kedaluwarsa. Silakan coba login ulang.', 401);
    }

    return {
      sub,
      email: normalizeEmail(email),
      emailVerified: Boolean(emailVerified),
      name: name?.trim() || email.split('@')[0] || 'Google User',
      picture: picture || null,
    };
  } catch (error) {
    if (error instanceof UserServiceError) {
      throw error;
    }
    logger.warn({ error: error instanceof Error ? error.message : error }, 'Google token verification failed');
    throw new UserServiceError('Verifikasi token Google gagal. Silakan coba lagi.', 401);
  }
}

export async function authenticateGoogleUser(idToken: string): Promise<PublicUserRecord> {
  const db = requireDb();
  const googleProfile = await verifyGoogleIdToken(idToken);
  const existing = await findStoredUserByEmail(googleProfile.email);

  if (!existing) {
    if (config.google.autoRegisterPending) {
      const id = generateUserId();
      const nowIso = new Date().toISOString();
      const pendingUser: StoredUserRecord = {
        id,
        name: googleProfile.name,
        email: googleProfile.email,
        username: null,
        password_hash: null,
        password_salt: null,
        google_sub: googleProfile.sub,
        avatar_url: googleProfile.picture,
        role: 'operator',
        status: 'pending',
        created_at: nowIso,
        updated_at: nowIso,
        last_login_at: null,
      };

      await db.ref().update({
        [`${USERS_PATH}/${id}`]: pendingUser,
        [`${USER_EMAIL_INDEX_PATH}/${encodeIndexKey(googleProfile.email)}`]: id,
      });

      logger.info({ userId: id, email: googleProfile.email }, 'Auto-registered pending Google user');
      throw new UserServiceError(
        'Akun Google Anda telah didaftarkan dengan status pending. Hubungi admin untuk aktivasi.',
        403
      );
    }

    throw new UserServiceError(
      `Email ${googleProfile.email} belum terdaftar. Hubungi admin untuk didaftarkan di manajemen user.`,
      403
    );
  }

  if (existing.status === 'pending') {
    throw new UserServiceError('Akun Anda masih berstatus pending. Menunggu persetujuan admin.', 403);
  }

  if (existing.status === 'suspend') {
    throw new UserServiceError('Akun Anda sedang ditangguhkan (suspend). Hubungi admin.', 403);
  }

  if (existing.google_sub && existing.google_sub !== googleProfile.sub) {
    logger.warn(
      { userId: existing.id, email: existing.email },
      'Rejected Google login: google_sub mismatch against linked account'
    );
    throw new UserServiceError(
      'Akun Google tidak cocok dengan identitas Google yang sebelumnya tertaut pada email ini. Hubungi administrator.',
      403
    );
  }

  const nowIso = new Date().toISOString();
  const updated: StoredUserRecord = {
    ...existing,
    name: existing.name || googleProfile.name,
    google_sub: googleProfile.sub,
    avatar_url: googleProfile.picture || existing.avatar_url,
    last_login_at: nowIso,
    updated_at: nowIso,
  };

  await db.ref(`${USERS_PATH}/${existing.id}`).update({
    name: updated.name,
    google_sub: updated.google_sub,
    avatar_url: updated.avatar_url,
    last_login_at: updated.last_login_at,
    updated_at: updated.updated_at,
  });

  logger.info({ userId: existing.id, email: existing.email }, 'User authenticated via Google');
  return toPublicUser(updated);
}
