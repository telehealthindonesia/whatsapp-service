import { config } from '../config/env.js';
import { getFirebaseDatabase } from './firebaseDb.js';
import { hasUserClaimedTrial, listSubscriptions } from './subscriptionService.js';
import { listApiKeys } from './apiKeyService.js';
import { whatsAppCore } from '../core/baileys.js';
import type { TarifLimits } from './tarifService.js';
import { logger } from '../utils/logger.js';

export class QuotaError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'QuotaError';
  }
}

export interface UserQuotaSummary {
  enforcement_enabled: boolean;
  is_bypass: boolean;
  has_active_subscription: boolean;
  is_trial_only: boolean;
  has_claimed_trial: boolean;
  active_subscriptions_count: number;
  active_plans: string[];
  month_key: string;
  limits: TarifLimits;
  usage: {
    active_sessions: number;
    messages_this_month: number;
    active_api_keys: number;
  };
  remaining: {
    messages_this_month: number | null;
    api_keys: number | null;
  };
}

const MONTHLY_USAGE_PATH = 'whatsapp/monthlyUsage';

export function getCurrentMonthKey(now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: config.reports.timezone || 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value || String(now.getUTCFullYear());
    const month =
      parts.find((p) => p.type === 'month')?.value ||
      String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  } catch {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }
}

function isBypassUser(userId: string): boolean {
  return userId === 'super_admin' || userId === 'bootstrap_admin';
}

function aggregateLimits(list: TarifLimits[]): TarifLimits {
  if (list.length === 0) {
    return {
      max_sessions: 0,
      max_messages_per_month: 0,
      max_api_keys: 0,
      allow_broadcast: false,
    };
  }

  let maxSessions: number | null = 0;
  let maxMessages: number | null = 0;
  let maxApiKeys: number | null = 0;
  let allowBroadcast = false;

  for (const item of list) {
    if (maxSessions !== null) {
      if (item.max_sessions === null) maxSessions = null;
      else maxSessions += item.max_sessions;
    }
    if (maxMessages !== null) {
      if (item.max_messages_per_month === null) maxMessages = null;
      else maxMessages += item.max_messages_per_month;
    }
    if (maxApiKeys !== null) {
      if (item.max_api_keys === null) maxApiKeys = null;
      else maxApiKeys += item.max_api_keys;
    }
    if (item.allow_broadcast) {
      allowBroadcast = true;
    }
  }

  return {
    max_sessions: maxSessions,
    max_messages_per_month: maxMessages,
    max_api_keys: maxApiKeys,
    allow_broadcast: allowBroadcast,
  };
}

async function getMonthlyMessagesSent(userId: string, monthKey: string): Promise<number> {
  const db = getFirebaseDatabase();
  if (!db) return 0;

  try {
    const snap = await db.ref(`${MONTHLY_USAGE_PATH}/${userId}/${monthKey}/messages_sent`).get();
    const val = Number(snap.val() || 0);
    return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
  } catch (error) {
    logger.warn(
      { userId, monthKey, error: error instanceof Error ? error.message : error },
      'Failed to read monthly message usage'
    );
    return 0;
  }
}

async function incrementMonthlyMessagesSent(
  userId: string,
  monthKey: string,
  delta: number
): Promise<number> {
  const db = getFirebaseDatabase();
  if (!db || delta <= 0) return 0;

  try {
    const ref = db.ref(`${MONTHLY_USAGE_PATH}/${userId}/${monthKey}`);
    const nowIso = new Date().toISOString();
    const result = await ref.transaction((current) => {
      const prev =
        current && typeof current === 'object' && typeof current.messages_sent === 'number'
          ? Math.floor(current.messages_sent)
          : 0;
      return {
        messages_sent: prev + delta,
        updated_at: nowIso,
      };
    });
    const nextVal = result.snapshot.val() as { messages_sent?: number } | null;
    return Number(nextVal?.messages_sent || 0);
  } catch (error) {
    logger.warn(
      { userId, monthKey, delta, error: error instanceof Error ? error.message : error },
      'Failed to increment monthly message usage'
    );
    return 0;
  }
}

const TRIAL_MAX_MESSAGES = 100;
const TRIAL_MAX_API_KEYS = 1;
const TRIAL_MAX_SESSIONS = 1;

function getEffectiveLimitsForSubscription(
  limits: TarifLimits,
  isTrial: boolean
): TarifLimits {
  if (!isTrial) return limits;
  return {
    max_sessions:
      limits.max_sessions === null
        ? TRIAL_MAX_SESSIONS
        : Math.min(limits.max_sessions, TRIAL_MAX_SESSIONS),
    max_messages_per_month:
      limits.max_messages_per_month === null
        ? TRIAL_MAX_MESSAGES
        : Math.min(limits.max_messages_per_month, TRIAL_MAX_MESSAGES),
    max_api_keys:
      limits.max_api_keys === null
        ? TRIAL_MAX_API_KEYS
        : Math.min(limits.max_api_keys, TRIAL_MAX_API_KEYS),
    allow_broadcast: false,
  };
}

export async function getUserQuotaSummary(userId: string): Promise<UserQuotaSummary> {
  const enforcementEnabled = config.subscription.enforcementEnabled;
  const bypass = isBypassUser(userId);
  const monthKey = getCurrentMonthKey();
  const db = getFirebaseDatabase();

  const [messagesThisMonth, activeApiKeysCount, claimedTrial] = await Promise.all([
    getMonthlyMessagesSent(userId, monthKey),
    db
      ? listApiKeys({ status: 'active', userId })
          .then((keys) => keys.length)
          .catch(() => 0)
      : Promise.resolve(0),
    db && !bypass ? hasUserClaimedTrial(userId).catch(() => false) : Promise.resolve(false),
  ]);

  const activeSessions = whatsAppCore.isReady(userId) ? 1 : 0;

  if (bypass || !db) {
    return {
      enforcement_enabled: enforcementEnabled,
      is_bypass: true,
      has_active_subscription: true,
      is_trial_only: false,
      has_claimed_trial: false,
      active_subscriptions_count: 0,
      active_plans: bypass ? ['Super Admin (Unlimited)'] : [],
      month_key: monthKey,
      limits: {
        max_sessions: null,
        max_messages_per_month: null,
        max_api_keys: null,
        allow_broadcast: true,
      },
      usage: {
        active_sessions: activeSessions,
        messages_this_month: messagesThisMonth,
        active_api_keys: activeApiKeysCount,
      },
      remaining: {
        messages_this_month: null,
        api_keys: null,
      },
    };
  }

  const nowMs = Date.now();
  const subs = await listSubscriptions({
    userId,
    isAdmin: false,
    scope: 'mine',
  });

  const validActiveSubs = subs.filter((s) => {
    if ((s.status !== 'active' && s.status !== 'trial') || !s.end_periode) return false;
    const endMs = Date.parse(s.end_periode);
    return !Number.isNaN(endMs) && endMs > nowMs;
  });

  const isTrialOnly =
    validActiveSubs.length > 0 && validActiveSubs.every((s) => s.status === 'trial');

  const limits = aggregateLimits(
    validActiveSubs.map((s) =>
      getEffectiveLimitsForSubscription(s.tarif_snapshot.limits, s.status === 'trial')
    )
  );
  const remainingMessages =
    limits.max_messages_per_month === null
      ? null
      : Math.max(0, limits.max_messages_per_month - messagesThisMonth);
  const remainingApiKeys =
    limits.max_api_keys === null ? null : Math.max(0, limits.max_api_keys - activeApiKeysCount);

  return {
    enforcement_enabled: enforcementEnabled,
    is_bypass: false,
    has_active_subscription: validActiveSubs.length > 0,
    is_trial_only: isTrialOnly,
    has_claimed_trial: claimedTrial,
    active_subscriptions_count: validActiveSubs.length,
    active_plans: validActiveSubs.map((s) =>
      s.status === 'trial'
        ? `${s.nama_langganan} (${s.tarif_snapshot.name} · Free Trial)`
        : `${s.nama_langganan} (${s.tarif_snapshot.name})`
    ),
    month_key: monthKey,
    limits,
    usage: {
      active_sessions: activeSessions,
      messages_this_month: messagesThisMonth,
      active_api_keys: activeApiKeysCount,
    },
    remaining: {
      messages_this_month: remainingMessages,
      api_keys: remainingApiKeys,
    },
  };
}

export async function assertActiveSubscriptionForSession(userId: string): Promise<void> {
  if (!config.subscription.enforcementEnabled || isBypassUser(userId) || !getFirebaseDatabase()) {
    return;
  }

  const summary = await getUserQuotaSummary(userId);
  if (!summary.has_active_subscription) {
    throw new QuotaError(
      'Anda belum memiliki langganan aktif. Silakan aktifkan paket terlebih dahulu di menu Langganan Saya untuk menghubungkan WhatsApp.',
      403,
      { code: 'NO_ACTIVE_SUBSCRIPTION' }
    );
  }

  if (summary.limits.max_sessions !== null && summary.limits.max_sessions < 1) {
    throw new QuotaError(
      'Paket langganan Anda tidak memiliki kuota sesi WhatsApp aktif.',
      403,
      { code: 'SESSION_LIMIT_REACHED' }
    );
  }
}

export async function assertCanCreateApiKey(userId: string): Promise<void> {
  if (!config.subscription.enforcementEnabled || isBypassUser(userId) || !getFirebaseDatabase()) {
    return;
  }

  const summary = await getUserQuotaSummary(userId);
  if (!summary.has_active_subscription) {
    throw new QuotaError(
      'Anda belum memiliki langganan aktif. Aktifkan paket di menu Langganan Saya sebelum membuat API Key.',
      403,
      { code: 'NO_ACTIVE_SUBSCRIPTION' }
    );
  }

  const limit = summary.limits.max_api_keys;
  if (limit !== null && summary.usage.active_api_keys >= limit) {
    throw new QuotaError(
      `Batas maksimal API Key aktif tercapai (${summary.usage.active_api_keys}/${limit}). Nonaktifkan API Key lama atau upgrade paket Anda.`,
      403,
      {
        code: 'API_KEY_LIMIT_REACHED',
        used: summary.usage.active_api_keys,
        limit,
      }
    );
  }
}

export async function assertAndConsumeMessageQuota(
  userId: string,
  count: number,
  options?: { isBroadcast?: boolean }
): Promise<void> {
  const safeCount = Math.max(1, Math.floor(count));
  const monthKey = getCurrentMonthKey();

  if (!config.subscription.enforcementEnabled || isBypassUser(userId) || !getFirebaseDatabase()) {
    // Tetap catat pemakaian untuk statistik bila Firebase aktif
    if (getFirebaseDatabase()) {
      void incrementMonthlyMessagesSent(userId, monthKey, safeCount);
    }
    return;
  }

  const summary = await getUserQuotaSummary(userId);
  if (!summary.has_active_subscription) {
    throw new QuotaError(
      'Anda belum memiliki langganan aktif. Silakan aktifkan atau perpanjang paket di menu Langganan Saya untuk mengirim pesan.',
      403,
      { code: 'NO_ACTIVE_SUBSCRIPTION' }
    );
  }

  if (options?.isBroadcast && !summary.limits.allow_broadcast) {
    throw new QuotaError(
      'Paket langganan Anda saat ini tidak mendukung fitur Broadcast Massal. Silakan upgrade ke paket Basic, Pro, atau Enterprise.',
      403,
      { code: 'BROADCAST_NOT_ALLOWED' }
    );
  }

  const limit = summary.limits.max_messages_per_month;
  if (limit !== null && summary.usage.messages_this_month + safeCount > limit) {
    const remaining = Math.max(0, limit - summary.usage.messages_this_month);
    throw new QuotaError(
      `Kuota pesan bulanan tidak mencukupi (terpakai ${summary.usage.messages_this_month.toLocaleString('id-ID')} / ${limit.toLocaleString('id-ID')}, sisa ${remaining.toLocaleString('id-ID')}, dibutuhkan ${safeCount.toLocaleString('id-ID')}).`,
      429,
      {
        code: 'MESSAGE_QUOTA_EXCEEDED',
        month_key: monthKey,
        used: summary.usage.messages_this_month,
        limit,
        remaining,
        requested: safeCount,
      }
    );
  }

  await incrementMonthlyMessagesSent(userId, monthKey, safeCount);
}
