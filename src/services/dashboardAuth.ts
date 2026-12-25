import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

const SESSION_COOKIE = 'tsi_dashboard_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const credentialsPath = path.join(config.sessionDir, 'dashboard-auth.json');

const storedCredentialsSchema = z.object({
  username: z.string().min(3).max(64),
  salt: z.string().min(16),
  passwordHash: z.string().min(32),
});

type StoredCredentials = z.infer<typeof storedCredentialsSchema>;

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

const sessions = new Map<string, number>();
const failedLoginAttempts = new Map<string, number[]>();

function getClientKey(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(clientKey: string): void {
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

function recordFailedAttempt(clientKey: string): void {
  const now = Date.now();
  const attempts = (failedLoginAttempts.get(clientKey) || []).filter(
    (ts) => now - ts < LOGIN_WINDOW_MS
  );
  attempts.push(now);
  failedLoginAttempts.set(clientKey, attempts);
}

function clearFailedAttempts(clientKey: string): void {
  failedLoginAttempts.delete(clientKey);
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

export function hasDashboardSession(req: Request): boolean {
  const token = getCookieValue(req, SESSION_COOKIE);
  if (!token) {
    return false;
  }

  const expiresAt = sessions.get(token);
  if (!expiresAt) {
    return false;
  }

  if (expiresAt <= Date.now()) {
    sessions.delete(token);
    return false;
  }

  return true;
}

export function requireDashboardSession(
  req: Request,
  res: ExpressResponse,
  next: NextFunction
): void {
  if (!hasDashboardSession(req)) {
    res.status(401).json({ success: false, message: 'Dashboard login required.' });
    return;
  }

  next();
}

export function verifyDashboardLogin(req: Request, username: string, password: string): void {
  const clientKey = getClientKey(req);
  checkRateLimit(clientKey);

  const usernameMatches = safeCompareStrings(username.trim(), activeCredentials.creds.username);
  const passwordMatches = verifyPasswordAgainstActive(password);

  if (!usernameMatches || !passwordMatches) {
    recordFailedAttempt(clientKey);
    throw new DashboardAuthError('Username atau password salah.', 401);
  }

  clearFailedAttempts(clientKey);
}

export function createDashboardSession(): { token: string; maxAgeSeconds: number } {
  const now = Date.now();
  for (const [sessionToken, expiresAt] of sessions) {
    if (expiresAt <= now) {
      sessions.delete(sessionToken);
    }
  }

  const token = randomBytes(32).toString('base64url');
  sessions.set(token, now + SESSION_TTL_SECONDS * 1000);
  return { token, maxAgeSeconds: SESSION_TTL_SECONDS };
}

export function getDashboardSessionCookie(token: string, maxAgeSeconds: number): string {
  const secure = config.dashboard.cookieSecure ? '; Secure' : '';
  const expires = maxAgeSeconds === 0 ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : '';
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${expires}${secure}`;
}

export function clearDashboardSession(req: Request): void {
  const token = getCookieValue(req, SESSION_COOKIE);
  if (token) {
    sessions.delete(token);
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
