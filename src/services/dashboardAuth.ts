import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { redisConnection } from '../queues/redis.js';
import {
  authenticateGoogleUser,
  authenticateLocalDbUser,
  type UserRole,
} from './userService.js';

const SESSION_COOKIE = 'tsi_dashboard_session';
const SESSION_REDIS_PREFIX = 'tsi:dashboard:session:';
const USER_SESSIONS_REDIS_PREFIX = 'tsi:dashboard:user_sessions:';
const LOGIN_RL_REDIS_PREFIX = 'tsi:ratelimit:login:';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_WINDOW_SECONDS = Math.ceil(LOGIN_WINDOW_MS / 1000);
const credentialsPath = path.join(config.sessionDir, 'dashboard-auth.json');

const storedCredentialsSchema = z.object({
  username: z.string().min(3).max(64),
  salt: z.string().min(16),
  passwordHash: z.string().min(32),
});

type StoredCredentials = z.infer<typeof storedCredentialsSchema>;

export type SessionRole = 'super_admin' | UserRole;

export function isAdminRole(role?: string | null): boolean {
  return role === 'super_admin' || role === 'admin';
}

export interface DashboardSessionUser {
  id: string;
  username: string;
  name: string;
  email: string | null;
  role: SessionRole;
  avatarUrl: string | null;
  authMethod: 'local' | 'google' | 'env';
}

interface DashboardSessionEntry {
  expiresAt: number;
  user: DashboardSessionUser;
}

declare global {
  namespace Express {
    interface Request {
      dashboardUser?: DashboardSessionUser;
    }
  }
}

export class DashboardAuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'DashboardAuthError';
  }
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

function buildEnvCredentials(): { creds: StoredCredentials; source: 'env' } {
  const salt = randomBytes(16).toString('hex');
  return {
    creds: {
      username: config.dashboard.username,
      salt,
      passwordHash: hashPassword(config.dashboard.password, salt),
    },
    source: 'env',
  };
}

function loadCredentials(): { creds: StoredCredentials; source: 'file' | 'env' } {
  if (!existsSync(credentialsPath)) {
    return buildEnvCredentials();
  }

  try {
    const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8')) as unknown;
    const result = storedCredentialsSchema.safeParse(parsed);
    if (result.success) {
      return { creds: result.data, source: 'file' };
    }
    logger.warn('Existing dashboard-auth.json does not match username/password schema; falling back to environment credentials.');
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : error }, 'Failed to read dashboard-auth.json; falling back to environment credentials.');
  }

  return buildEnvCredentials();
}

let activeCredentials = loadCredentials();

const sessions = new Map<string, DashboardSessionEntry>();
const failedLoginAttempts = new Map<string, number[]>();

function getClientKey(req: Request): string {
  // Gunakan req.ip yang menghormati setting Express 'trust proxy' (tidak mempercayai header X-Forwarded-For mentah)
  return req.ip || req.socket.remoteAddress || 'unknown';
}

async function checkRateLimit(clientKey: string): Promise<void> {
  try {
    const countRaw = await redisConnection.get(`${LOGIN_RL_REDIS_PREFIX}${clientKey}`);
    if (countRaw && Number(countRaw) >= LOGIN_MAX_ATTEMPTS) {
      throw new DashboardAuthError(
        'Terlalu banyak percobaan login gagal. Coba lagi dalam 15 menit.',
        429
      );
    }
    return;
  } catch (error) {
    if (error instanceof DashboardAuthError) throw error;
    // Fallback ke in-memory Map jika Redis tidak terjangkau
  }

  const now = Date.now();
  const attempts = (failedLoginAttempts.get(clientKey) || []).filter(
    (ts) => now - ts < LOGIN_WINDOW_MS
  );
  failedLoginAttempts.set(clientKey, attempts);

  if (attempts.length >= LOGIN_MAX_ATTEMPTS) {
    throw new DashboardAuthError(
      'Terlalu banyak percobaan login gagal. Coba lagi dalam 15 menit.',
      429
    );
  }
}

async function recordFailedAttempt(clientKey: string): Promise<void> {
  try {
    const key = `${LOGIN_RL_REDIS_PREFIX}${clientKey}`;
    const count = await redisConnection.incr(key);
    if (count === 1) {
      await redisConnection.expire(key, LOGIN_WINDOW_SECONDS);
    }
    return;
  } catch {
    // Fallback ke in-memory Map
  }

  const now = Date.now();
  const attempts = (failedLoginAttempts.get(clientKey) || []).filter(
    (ts) => now - ts < LOGIN_WINDOW_MS
  );
  attempts.push(now);
  failedLoginAttempts.set(clientKey, attempts);
}

async function clearFailedAttempts(clientKey: string): Promise<void> {
  failedLoginAttempts.delete(clientKey);
  try {
    await redisConnection.del(`${LOGIN_RL_REDIS_PREFIX}${clientKey}`);
  } catch {
    // ignore
  }
}

function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function verifyPasswordAgainstActive(password: string): boolean {
  const candidateHash = hashPassword(password, activeCredentials.creds.salt);
  return safeCompareStrings(candidateHash, activeCredentials.creds.passwordHash);
}

function getCookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) {
    return undefined;
  }

  for (const part of cookieHeader.split(';')) {
    const [cookieName, ...valueParts] = part.trim().split('=');
    if (cookieName === name) {
      return valueParts.join('=');
    }
  }

  return undefined;
}

export async function getDashboardSession(req: Request): Promise<DashboardSessionUser | null> {
  const token = getCookieValue(req, SESSION_COOKIE);
  if (!token) {
    return null;
  }

  const cached = sessions.get(token);
  if (cached) {
    if (cached.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return cached.user;
  }

  // Fallback ke Redis agar sesi tetap bertahan setelah container restart
  try {
    const raw = await redisConnection.get(`${SESSION_REDIS_PREFIX}${token}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as DashboardSessionEntry;
    if (!parsed?.user || !parsed.expiresAt || parsed.expiresAt <= Date.now()) {
      void redisConnection.del(`${SESSION_REDIS_PREFIX}${token}`).catch(() => {});
      return null;
    }
    sessions.set(token, parsed);
    return parsed.user;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error },
      'Failed to load dashboard session from Redis'
    );
    return null;
  }
}

export async function hasDashboardSession(req: Request): Promise<boolean> {
  return (await getDashboardSession(req)) !== null;
}

export async function requireDashboardSession(
  req: Request,
  res: ExpressResponse,
  next: NextFunction
): Promise<void> {
  const user = await getDashboardSession(req);
  if (!user) {
    res.status(401).json({ success: false, message: 'Dashboard login required.' });
    return;
  }

  req.dashboardUser = user;
  next();
}

export async function requireAdminSession(
  req: Request,
  res: ExpressResponse,
  next: NextFunction
): Promise<void> {
  const user = await getDashboardSession(req);
  if (!user) {
    res.status(401).json({ success: false, message: 'Dashboard login required.' });
    return;
  }

  if (!isAdminRole(user.role)) {
    res.status(403).json({
      success: false,
      message: 'Forbidden: Hanya Super Admin atau Admin yang dapat mengakses fitur ini.',
    });
    return;
  }

  req.dashboardUser = user;
  next();
}

export async function requireSuperAdminSession(
  req: Request,
  res: ExpressResponse,
  next: NextFunction
): Promise<void> {
  const user = await getDashboardSession(req);
  if (!user) {
    res.status(401).json({ success: false, message: 'Dashboard login required.' });
    return;
  }

  if (user.role !== 'super_admin') {
    res.status(403).json({
      success: false,
      message: 'Forbidden: Hanya Super Admin yang dapat mengakses pengaturan ini.',
    });
    return;
  }

  req.dashboardUser = user;
  next();
}

export function requireWriteRole(
  req: Request,
  res: ExpressResponse,
  next: NextFunction
): void {
  if (req.apiKey) {
    if (req.apiKeyOwnerRole === 'viewer') {
      res.status(403).json({
        success: false,
        message: 'Forbidden: API Key milik role viewer hanya memiliki akses baca (read-only).',
      });
      return;
    }
    next();
    return;
  }

  if (req.dashboardUser?.role === 'viewer') {
    res.status(403).json({
      success: false,
      message: 'Forbidden: Role viewer hanya memiliki akses baca (read-only).',
    });
    return;
  }

  next();
}

export async function verifyDashboardLogin(
  req: Request,
  username: string,
  password: string
): Promise<DashboardSessionUser> {
  const clientKey = getClientKey(req);
  const normalizedUserKey = `user:${username.trim().toLowerCase()}`;
  await Promise.all([checkRateLimit(clientKey), checkRateLimit(normalizedUserKey)]);

  // 1. Cek default Super Admin dari .env (atau override dashboard-auth.json)
  const usernameMatches = safeCompareStrings(username.trim(), activeCredentials.creds.username);
  const passwordMatches = verifyPasswordAgainstActive(password);

  if (usernameMatches && passwordMatches) {
    await Promise.all([clearFailedAttempts(clientKey), clearFailedAttempts(normalizedUserKey)]);
    return {
      id: 'super_admin',
      username: activeCredentials.creds.username,
      name: 'Super Admin',
      email: null,
      role: 'super_admin',
      avatarUrl: null,
      authMethod: 'env',
    };
  }

  // 2. Cek user dinamis di Firebase DB (via username atau email)
  try {
    const dbUser = await authenticateLocalDbUser(username, password);
    if (dbUser) {
      await Promise.all([clearFailedAttempts(clientKey), clearFailedAttempts(normalizedUserKey)]);
      return {
        id: dbUser.id,
        username: dbUser.username || dbUser.email,
        name: dbUser.name,
        email: dbUser.email,
        role: dbUser.role,
        avatarUrl: dbUser.avatar_url,
        authMethod: 'local',
      };
    }
  } catch (error) {
    await Promise.all([recordFailedAttempt(clientKey), recordFailedAttempt(normalizedUserKey)]);
    throw error;
  }

  await Promise.all([recordFailedAttempt(clientKey), recordFailedAttempt(normalizedUserKey)]);
  throw new DashboardAuthError('Username atau password salah.', 401);
}

export async function verifyGoogleLogin(
  req: Request,
  credential: string
): Promise<DashboardSessionUser> {
  const clientKey = getClientKey(req);
  await checkRateLimit(clientKey);

  try {
    const dbUser = await authenticateGoogleUser(credential);
    await clearFailedAttempts(clientKey);
    return {
      id: dbUser.id,
      username: dbUser.username || dbUser.email,
      name: dbUser.name,
      email: dbUser.email,
      role: dbUser.role,
      avatarUrl: dbUser.avatar_url,
      authMethod: 'google',
    };
  } catch (error) {
    await recordFailedAttempt(clientKey);
    throw error;
  }
}

export async function createDashboardSession(user: DashboardSessionUser): Promise<{
  token: string;
  maxAgeSeconds: number;
}> {
  const now = Date.now();
  for (const [sessionToken, entry] of sessions) {
    if (entry.expiresAt <= now) {
      sessions.delete(sessionToken);
    }
  }

  const token = randomBytes(32).toString('base64url');
  const entry: DashboardSessionEntry = {
    expiresAt: now + SESSION_TTL_SECONDS * 1000,
    user,
  };
  sessions.set(token, entry);

  try {
    await redisConnection
      .multi()
      .set(`${SESSION_REDIS_PREFIX}${token}`, JSON.stringify(entry), 'EX', SESSION_TTL_SECONDS)
      .sadd(`${USER_SESSIONS_REDIS_PREFIX}${user.id}`, token)
      .expire(`${USER_SESSIONS_REDIS_PREFIX}${user.id}`, SESSION_TTL_SECONDS)
      .exec();
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error },
      'Failed to persist dashboard session in Redis (using in-memory fallback)'
    );
  }

  return { token, maxAgeSeconds: SESSION_TTL_SECONDS };
}

export async function revokeUserSessions(userId: string): Promise<void> {
  // Bersihkan L1 cache di memori
  for (const [token, entry] of sessions.entries()) {
    if (entry.user.id === userId) {
      sessions.delete(token);
    }
  }

  // Bersihkan seluruh token milik user di Redis
  try {
    const userSetKey = `${USER_SESSIONS_REDIS_PREFIX}${userId}`;
    const tokens = await redisConnection.smembers(userSetKey);
    const pipeline = redisConnection.multi();
    for (const token of tokens) {
      pipeline.del(`${SESSION_REDIS_PREFIX}${token}`);
    }
    pipeline.del(userSetKey);
    await pipeline.exec();
    logger.info({ userId, revokedCount: tokens.length }, 'Revoked active dashboard sessions for user');
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error, userId },
      'Failed to revoke user sessions in Redis'
    );
  }
}

export function getDashboardSessionCookie(token: string, maxAgeSeconds: number): string {
  const secure = config.dashboard.cookieSecure ? '; Secure' : '';
  const expires = maxAgeSeconds === 0 ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : '';
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${expires}${secure}`;
}

export async function clearDashboardSession(req: Request): Promise<void> {
  const token = getCookieValue(req, SESSION_COOKIE);
  if (token) {
    const existing = sessions.get(token);
    sessions.delete(token);
    try {
      const pipeline = redisConnection.multi().del(`${SESSION_REDIS_PREFIX}${token}`);
      if (existing?.user?.id) {
        pipeline.srem(`${USER_SESSIONS_REDIS_PREFIX}${existing.user.id}`, token);
      }
      await pipeline.exec();
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : error },
        'Failed to delete dashboard session from Redis'
      );
    }
  }
}

export function getDashboardAccountInfo(): { username: string; source: 'file' | 'env' } {
  return {
    username: activeCredentials.creds.username,
    source: activeCredentials.source,
  };
}

export function updateDashboardCredentials(
  currentPassword: string,
  nextUsername: string,
  nextPassword?: string
): { username: string; source: 'file' } {
  if (!verifyPasswordAgainstActive(currentPassword)) {
    throw new DashboardAuthError('Password saat ini salah.', 401);
  }

  const trimmedUsername = nextUsername.trim();
  const salt = nextPassword ? randomBytes(16).toString('hex') : activeCredentials.creds.salt;
  const passwordHash = nextPassword
    ? hashPassword(nextPassword, salt)
    : activeCredentials.creds.passwordHash;

  const updated: StoredCredentials = storedCredentialsSchema.parse({
    username: trimmedUsername,
    salt,
    passwordHash,
  });

  mkdirSync(config.sessionDir, { recursive: true });
  writeFileSync(credentialsPath, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 });
  activeCredentials = { creds: updated, source: 'file' };

  return { username: updated.username, source: 'file' };
}
