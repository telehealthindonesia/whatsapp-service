import { config } from '../config/env.js';
import {
  getFirebaseDatabase,
  isFirebaseEnabled,
  type StoredMessageRecord,
} from './firebaseDb.js';
import { logger } from '../utils/logger.js';

const MESSAGES_PATH = 'whatsapp/messages';
const REPORTS_ROOT_PATH = 'whatsapp/reports';
const DAILY_REPORTS_PATH = `${REPORTS_ROOT_PATH}/daily`;
const MONTHLY_REPORTS_PATH = `${REPORTS_ROOT_PATH}/monthly`;
const REPORTS_META_PATH = `${REPORTS_ROOT_PATH}/meta`;

export type ReportSyncTrigger = 'scheduler' | 'startup' | 'manual';

export interface ReportMetrics {
  total: number;
  success: number;
  failed: number;
  pending: number;
  successRate: number;
}

export interface StoredReportBucket extends ReportMetrics {
  period: string; // YYYY-MM-DD (daily) atau YYYY-MM (monthly)
  updatedAt: string;
  byUser?: Record<string, ReportMetrics>;
}

export interface ReportRow extends ReportMetrics {
  period: string;
  updatedAt: string;
}

export interface ReportMeta {
  lastSyncedAt: string | null;
  timezone: string;
  cron: string;
  totalMessagesScanned: number;
  dailyCount: number;
  monthlyCount: number;
  trigger: ReportSyncTrigger | null;
}

export interface ReportQueryResult {
  firebaseEnabled: boolean;
  meta: ReportMeta;
  summary: ReportMetrics;
  items: ReportRow[];
}

const SUCCESS_STATUSES = new Set(['sent', 'delivered', 'read', 'played']);

function sanitizeRtdbKey(key: string): string {
  return key.replace(/[.#$\[\]\/]/g, '_');
}

function computeSuccessRate(success: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((success / total) * 10000) / 100;
}

function createEmptyMetrics(): ReportMetrics {
  return {
    total: 0,
    success: 0,
    failed: 0,
    pending: 0,
    successRate: 0,
  };
}

function addMessageToMetrics(metrics: ReportMetrics, status: string): void {
  metrics.total += 1;
  if (SUCCESS_STATUSES.has(status)) {
    metrics.success += 1;
  } else if (status === 'failed') {
    metrics.failed += 1;
  } else {
    metrics.pending += 1;
  }
}

function finalizeMetrics(metrics: ReportMetrics): ReportMetrics {
  metrics.successRate = computeSuccessRate(metrics.success, metrics.total);
  return metrics;
}

function formatDateKeyInTimezone(timestampMs: number, timeZone: string): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  try {
    // en-CA menghasilkan format YYYY-MM-DD
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke UTC jika timezone tidak valid
  }
  return date.toISOString().slice(0, 10);
}

export async function getReportMeta(): Promise<ReportMeta> {
  const fallback: ReportMeta = {
    lastSyncedAt: null,
    timezone: config.reports.timezone,
    cron: config.reports.cron,
    totalMessagesScanned: 0,
    dailyCount: 0,
    monthlyCount: 0,
    trigger: null,
  };

  const database = getFirebaseDatabase();
  if (!database) return fallback;

  try {
    const snap = await database.ref(REPORTS_META_PATH).get();
    const val = snap.val() as Partial<ReportMeta> | null;
    if (!val) return fallback;
    return {
      lastSyncedAt: val.lastSyncedAt ?? null,
      timezone: val.timezone || config.reports.timezone,
      cron: config.reports.cron,
      totalMessagesScanned: Number(val.totalMessagesScanned || 0),
      dailyCount: Number(val.dailyCount || 0),
      monthlyCount: Number(val.monthlyCount || 0),
      trigger: val.trigger ?? null,
    };
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.message : error }, 'Failed to read report meta');
    return fallback;
  }
}

/**
 * Menghitung ulang seluruh statistik pesan keluar (harian & bulanan)
 * dari whatsapp/messages lalu menyimpannya ke whatsapp/reports di Firebase RTDB.
 */
export async function syncMessageReports(trigger: ReportSyncTrigger = 'manual'): Promise<ReportMeta> {
  const database = getFirebaseDatabase();
  const timeZone = config.reports.timezone;
  const nowIso = new Date().toISOString();

  if (!database) {
    logger.warn('Firebase Realtime Database tidak aktif; sinkronisasi laporan dilewati.');
    return {
      lastSyncedAt: null,
      timezone: timeZone,
      cron: config.reports.cron,
      totalMessagesScanned: 0,
      dailyCount: 0,
      monthlyCount: 0,
      trigger,
    };
  }

  const snapshot = await database.ref(MESSAGES_PATH).get();
  const dailyMap = new Map<string, StoredReportBucket>();
  const monthlyMap = new Map<string, StoredReportBucket>();
  let totalMessagesScanned = 0;

  const ensureBucket = (map: Map<string, StoredReportBucket>, period: string): StoredReportBucket => {
    let bucket = map.get(period);
    if (!bucket) {
      bucket = {
        period,
        ...createEmptyMetrics(),
        updatedAt: nowIso,
        byUser: {},
      };
      map.set(period, bucket);
    }
    return bucket;
  };

  snapshot.forEach((child) => {
    const msg = child.val() as Omit<StoredMessageRecord, 'id'> | null;
    if (!msg) return;
    if (msg.direction !== 'outbound') return;

    totalMessagesScanned += 1;
    const ts = Number(msg.createdAt || msg.sentAt || msg.updatedAt || Date.now());
    const dayKey = formatDateKeyInTimezone(ts, timeZone);
    const monthKey = dayKey.slice(0, 7);
    const userKey = sanitizeRtdbKey(String(msg.userId || 'unknown'));
    const status = String(msg.status || 'queued');

    for (const [map, key] of [
      [dailyMap, dayKey],
      [monthlyMap, monthKey],
    ] as const) {
      const bucket = ensureBucket(map, key);
      addMessageToMetrics(bucket, status);
      if (!bucket.byUser) bucket.byUser = {};
      if (!bucket.byUser[userKey]) bucket.byUser[userKey] = createEmptyMetrics();
      addMessageToMetrics(bucket.byUser[userKey], status);
    }
  });

  const finalizeMap = (map: Map<string, StoredReportBucket>): Record<string, StoredReportBucket> => {
    const obj: Record<string, StoredReportBucket> = {};
    for (const [key, bucket] of map.entries()) {
      finalizeMetrics(bucket);
      if (bucket.byUser) {
        for (const uMetrics of Object.values(bucket.byUser)) {
          finalizeMetrics(uMetrics);
        }
      }
      obj[key] = bucket;
    }
    return obj;
  };

  const dailyObj = finalizeMap(dailyMap);
  const monthlyObj = finalizeMap(monthlyMap);

  const meta: ReportMeta = {
    lastSyncedAt: nowIso,
    timezone: timeZone,
    cron: config.reports.cron,
    totalMessagesScanned,
    dailyCount: dailyMap.size,
    monthlyCount: monthlyMap.size,
    trigger,
  };

  await database.ref(REPORTS_ROOT_PATH).set({
    daily: dailyObj,
    monthly: monthlyObj,
    meta,
  });

  logger.info(
    {
      trigger,
      totalMessagesScanned,
      dailyCount: dailyMap.size,
      monthlyCount: monthlyMap.size,
      timezone: timeZone,
    },
    'Message statistics reports synced to database'
  );

  return meta;
}

function projectBucketsToRows(
  rawBuckets: Record<string, StoredReportBucket> | null,
  userId?: string
): ReportRow[] {
  if (!rawBuckets) return [];
  const userKey = userId ? sanitizeRtdbKey(userId) : null;
  const rows: ReportRow[] = [];

  for (const [period, bucket] of Object.entries(rawBuckets)) {
    if (!bucket) continue;

    if (userKey) {
      const userMetrics = bucket.byUser?.[userKey];
      if (!userMetrics || userMetrics.total <= 0) continue;
      rows.push({
        period: bucket.period || period,
        total: Number(userMetrics.total || 0),
        success: Number(userMetrics.success || 0),
        failed: Number(userMetrics.failed || 0),
        pending: Number(userMetrics.pending || 0),
        successRate: computeSuccessRate(
          Number(userMetrics.success || 0),
          Number(userMetrics.total || 0)
        ),
        updatedAt: bucket.updatedAt || '',
      });
    } else {
      rows.push({
        period: bucket.period || period,
        total: Number(bucket.total || 0),
        success: Number(bucket.success || 0),
        failed: Number(bucket.failed || 0),
        pending: Number(bucket.pending || 0),
        successRate: computeSuccessRate(Number(bucket.success || 0), Number(bucket.total || 0)),
        updatedAt: bucket.updatedAt || '',
      });
    }
  }

  return rows;
}

function summarizeRows(rows: ReportRow[]): ReportMetrics {
  const summary = createEmptyMetrics();
  for (const row of rows) {
    summary.total += row.total;
    summary.success += row.success;
    summary.failed += row.failed;
    summary.pending += row.pending;
  }
  return finalizeMetrics(summary);
}

export async function getDailyReports(options?: {
  month?: string; // YYYY-MM
  from?: string; // YYYY-MM-DD
  to?: string; // YYYY-MM-DD
  userId?: string;
}): Promise<ReportQueryResult> {
  const firebaseEnabled = isFirebaseEnabled();
  const meta = await getReportMeta();

  const database = getFirebaseDatabase();
  if (!database) {
    return {
      firebaseEnabled,
      meta,
      summary: createEmptyMetrics(),
      items: [],
    };
  }

  const snap = await database.ref(DAILY_REPORTS_PATH).get();
  const raw = snap.val() as Record<string, StoredReportBucket> | null;
  let items = projectBucketsToRows(raw, options?.userId);

  if (options?.month) {
    items = items.filter((item) => item.period.startsWith(options.month!));
  }
  if (options?.from) {
    items = items.filter((item) => item.period >= options.from!);
  }
  if (options?.to) {
    items = items.filter((item) => item.period <= options.to!);
  }

  items.sort((a, b) => b.period.localeCompare(a.period));

  return {
    firebaseEnabled,
    meta,
    summary: summarizeRows(items),
    items,
  };
}

export async function getMonthlyReports(options?: {
  year?: string; // YYYY
  userId?: string;
}): Promise<ReportQueryResult> {
  const firebaseEnabled = isFirebaseEnabled();
  const meta = await getReportMeta();

  const database = getFirebaseDatabase();
  if (!database) {
    return {
      firebaseEnabled,
      meta,
      summary: createEmptyMetrics(),
      items: [],
    };
  }

  const snap = await database.ref(MONTHLY_REPORTS_PATH).get();
  const raw = snap.val() as Record<string, StoredReportBucket> | null;
  let items = projectBucketsToRows(raw, options?.userId);

  if (options?.year) {
    items = items.filter((item) => item.period.startsWith(options.year!));
  }

  items.sort((a, b) => b.period.localeCompare(a.period));

  return {
    firebaseEnabled,
    meta,
    summary: summarizeRows(items),
    items,
  };
}
