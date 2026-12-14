import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

const SESSION_COOKIE = 'tsi_dashboard_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;
const settingsPath = path.join(config.sessionDir, 'dashboard-auth.json');

const settingsSchema = z.object({
  telegramChatId: z.string().regex(/^-?\d+$/, 'Telegram Chat ID must be numeric'),
  otpTtlSeconds: z.number().int().min(60).max(900),
});

export type DashboardSettings = z.infer<typeof settingsSchema>;

export class DashboardAuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'DashboardAuthError';
  }
}

const defaultSettings: DashboardSettings = {
  telegramChatId: config.dashboard.telegramChatId,
  otpTtlSeconds: config.dashboard.otpTtlSeconds,
};

function readSettings(): DashboardSettings {
  if (!existsSync(settingsPath)) {
    return defaultSettings;
  }

  const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as unknown;
  return settingsSchema.parse(parsed);
}

let settings = readSettings();
let activeOtp: { code: string; expiresAt: number; attempts: number } | undefined;
let sentOtpTimestamps: number[] = [];
let lastOtpSentAt = 0;

const sessions = new Map<string, number>();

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

export function getDashboardSettings(): DashboardSettings {
  return { ...settings };
}

export function isTelegramConfigured(): boolean {
  return Boolean(config.dashboard.telegramBotToken && settings.telegramChatId);
}

async function sendTelegramMessage(chatId: string, text: string): Promise<void> {
  const token = config.dashboard.telegramBotToken;
  if (!token) {
    throw new DashboardAuthError('Telegram bot token is not configured on the server.', 503);
  }

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    logger.error(
      { errorType: error instanceof Error ? error.name : 'UnknownError' },
      'Telegram message delivery failed'
    );
    throw new DashboardAuthError('Unable to deliver the Telegram message.', 502);
  }

  let result: { ok?: boolean };
  try {
    result = (await response.json()) as { ok?: boolean };
  } catch {
    logger.error({ status: response.status }, 'Telegram returned an invalid response');
    throw new DashboardAuthError('Telegram returned an invalid response.', 502);
  }

  if (!response.ok || result.ok !== true) {
    logger.error({ status: response.status }, 'Telegram rejected the message request');
    throw new DashboardAuthError('Telegram rejected the message. Check the bot and Chat ID.', 502);
  }
}

export async function requestDashboardOtp(): Promise<void> {
  if (!config.dashboard.telegramBotToken || !settings.telegramChatId) {
    throw new DashboardAuthError(
      'Telegram OTP is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID on the server.',
      503
    );
  }

  const now = Date.now();
  sentOtpTimestamps = sentOtpTimestamps.filter((sentAt) => now - sentAt < 60 * 60 * 1000);
  if (now - lastOtpSentAt < OTP_COOLDOWN_MS || sentOtpTimestamps.length >= OTP_MAX_PER_HOUR) {
    throw new DashboardAuthError('OTP request limit reached. Please try again later.', 429);
  }

  lastOtpSentAt = now;
  sentOtpTimestamps.push(now);
  const code = String(randomInt(100_000, 1_000_000));
  await sendTelegramMessage(
    settings.telegramChatId,
    `Kode OTP TSI WhatsApp Gateway: ${code}\nBerlaku ${settings.otpTtlSeconds} detik. Jangan bagikan kode ini kepada siapa pun.`
  );

  activeOtp = {
    code,
    expiresAt: now + settings.otpTtlSeconds * 1000,
    attempts: 0,
  };
}

export function consumeDashboardOtp(code: string): void {
  if (!activeOtp || activeOtp.expiresAt <= Date.now()) {
    activeOtp = undefined;
    throw new DashboardAuthError('OTP is invalid or expired. Request a new code.', 401);
  }

  activeOtp.attempts += 1;
  const expected = Buffer.from(activeOtp.code);
  const provided = Buffer.from(code);
  const matches = provided.length === expected.length && timingSafeEqual(provided, expected);

  if (!matches) {
    if (activeOtp.attempts >= OTP_MAX_ATTEMPTS) {
      activeOtp = undefined;
    }
    throw new DashboardAuthError('OTP is invalid or expired. Request a new code.', 401);
  }

  activeOtp = undefined;
}

export function updateDashboardSettings(nextSettings: DashboardSettings): void {
  const validatedSettings = settingsSchema.parse(nextSettings);
  mkdirSync(config.sessionDir, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(validatedSettings, null, 2)}\n`, { mode: 0o600 });
  settings = validatedSettings;
}
