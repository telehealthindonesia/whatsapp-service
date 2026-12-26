import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { getFirebaseDatabase } from './firebaseDb.js';
import {
  getTarifById,
  type TarifAppRecord,
  type TarifBilledCycle,
  type TarifLimits,
} from './tarifService.js';
import {
  cancelMidtransTransaction,
  chargeMidtransCoreTransaction,
  createSnapTransaction,
  extractMidtransPaymentDetails,
  getMidtransPublicConfig,
  getMidtransTransactionStatus,
  mapMidtransStatusToInvoiceStatus,
  verifyMidtransSignature,
  type MidtransNotificationPayload,
  type PaymentChannel,
} from './midtransService.js';
import { redisConnection } from '../queues/redis.js';
import { messageQueue } from '../queues/messageQueue.js';
import { whatsAppCore } from '../core/baileys.js';
import { logger } from '../utils/logger.js';
import {
  redeemVoucherUsageByInvoice,
  releaseVoucherUsageByInvoice,
  reserveVoucherForInvoice,
  type InvoiceVoucherSnapshot,
} from './voucherService.js';
import { getUserById, listUsers, type PublicUserRecord } from './userService.js';

export const SUBSCRIPTION_STATUSES = [
  'pending_payment',
  'trial',
  'active',
  'expired',
  'cancelled',
  'suspended',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const INVOICE_STATUSES = [
  'unpaid',
  'pending',
  'paid',
  'expired',
  'failed',
  'cancelled',
  'refunded',
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_TYPES = ['initial', 'renewal', 'trial'] as const;
export type InvoiceType = (typeof INVOICE_TYPES)[number];

export interface TarifSnapshot {
  name: string;
  price: number;
  unit: string;
  billed: TarifBilledCycle;
  limits: TarifLimits;
}

export interface ReminderState {
  period_end: string | null;
  h7: boolean;
  h3: boolean;
  h1: boolean;
}

export interface SubscriptionRecord {
  id: string;
  user_id: string;
  nama_langganan: string;
  tarif_id: string;
  tarif_snapshot: TarifSnapshot;
  status: SubscriptionStatus;
  start_periode: string | null;
  end_periode: string | null;
  last_invoice_id: string | null;
  notify_phone: string | null;
  reminder_state: ReminderState;
  activated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MidtransPaymentInfo {
  order_id: string;
  payment_channel?: PaymentChannel | null;
  snap_token: string | null;
  snap_redirect_url: string | null;
  transaction_id: string | null;
  payment_type: string | null;
  transaction_status: string | null;
  fraud_status: string | null;
  settlement_time: string | null;
  last_webhook_at: string | null;
  va_bank?: string | null;
  va_number?: string | null;
  biller_code?: string | null;
  qr_string?: string | null;
  qr_url?: string | null;
  expiry_time?: string | null;
}

export interface InvoiceRecord {
  id: string;
  invoice_number: string;
  subscription_id: string;
  user_id: string;
  type: InvoiceType;
  tarif_id: string;
  tarif_snapshot: TarifSnapshot;
  qty: number;
  unit_price: number;
  subtotal: number;
  discount_amount: number;
  voucher_code: string | null;
  voucher_snapshot: InvoiceVoucherSnapshot | null;
  tax_amount: number;
  total_amount: number;
  currency: string;
  status: InvoiceStatus;
  applied_start_periode: string | null;
  applied_end_periode: string | null;
  midtrans: MidtransPaymentInfo | null;
  issued_at: string;
  due_at: string;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionWithLastInvoice extends SubscriptionRecord {
  last_invoice: InvoiceRecord | null;
  invoice_count?: number;
}

export interface SubscriptionOwnerSummary {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  role: string;
  status: string;
}

export interface AdminSubscriptionListItem extends SubscriptionWithLastInvoice {
  owner: SubscriptionOwnerSummary;
}

export interface AdminSubscriptionDetail extends SubscriptionDetail {
  owner: SubscriptionOwnerSummary;
}

export interface AdminSubscriptionSummary {
  total: number;
  active: number;
  trial: number;
  pending_payment: number;
  expired: number;
  suspended: number;
  cancelled: number;
  unique_users: number;
}

export type AdminCreateSubscriptionMode = 'activate_manual' | 'trial' | 'invoice_midtrans';

export interface AdminCreateSubscriptionInput {
  user_id: string;
  nama_langganan: string;
  tarif_id: string;
  qty: number;
  mode: AdminCreateSubscriptionMode;
  mark_as_free?: boolean;
  start_periode?: string | null;
  end_periode?: string | null;
  notify_phone?: string | null;
}

export interface AdminUpdateSubscriptionInput {
  nama_langganan?: string;
  tarif_id?: string;
  status?: SubscriptionStatus;
  start_periode?: string | null;
  end_periode?: string | null;
  notify_phone?: string | null;
}

export interface AdminExtendSubscriptionInput {
  qty?: number;
  days?: number;
  tarif_id?: string;
  create_invoice?: boolean;
  mark_as_free?: boolean;
}

export interface SubscriptionDetail extends SubscriptionRecord {
  invoices: InvoiceRecord[];
}

export interface InvoiceWithSubscription extends InvoiceRecord {
  subscription_name: string | null;
}

export interface SubscriptionActor {
  id: string;
  name: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
}

export interface CreateSubscriptionInput {
  nama_langganan: string;
  tarif_id: string;
  qty: number;
  notify_phone?: string | null;
  use_trial?: boolean;
  voucher_code?: string | null;
}

export interface RenewSubscriptionInput {
  tarif_id?: string;
  qty: number;
  replace_pending_invoice?: boolean;
  voucher_code?: string | null;
}

export interface PaymentPayload {
  provider: 'midtrans' | 'free';
  client_key: string | null;
  snap_js_url: string;
  snap_token: string | null;
  redirect_url: string | null;
}

export interface CreateSubscriptionResult {
  subscription: SubscriptionRecord;
  invoice: InvoiceRecord;
  payment: PaymentPayload;
}

export interface MaintenanceResult {
  expiredInvoices: number;
  expiredSubscriptions: number;
  remindersSent: number;
}

export class SubscriptionServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SubscriptionServiceError';
  }
}

const SUBSCRIPTIONS_PATH = 'whatsapp/subscriptions';
const USER_SUBSCRIPTIONS_PATH = 'whatsapp/userSubscriptions';
const TARIF_SUBSCRIPTIONS_PATH = 'whatsapp/tarifSubscriptions';
const INVOICES_PATH = 'whatsapp/invoices';
const SUBSCRIPTION_INVOICES_PATH = 'whatsapp/subscriptionInvoices';
const USER_INVOICES_PATH = 'whatsapp/userInvoices';
const INVOICE_ORDER_ID_INDEX_PATH = 'whatsapp/invoiceOrderIdIndex';
const PAYMENT_EVENTS_PATH = 'whatsapp/paymentEvents';
const USER_TRIAL_CLAIMED_PATH = 'whatsapp/userTrialClaimed';

const INVOICE_LOCK_PREFIX = 'tsi:lock:invoice:';
const INVOICE_SYNC_COOLDOWN_PREFIX = 'tsi:cooldown:inv_sync:';
const inMemoryLocks = new Set<string>();

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new SubscriptionServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Fitur manajemen langganan memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function generateSubscriptionId(): string {
  return `sub_${crypto.randomBytes(8).toString('hex')}`;
}

function generateInvoiceId(): string {
  return `inv_${crypto.randomBytes(8).toString('hex')}`;
}

function generateInvoiceNumber(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INV-${y}${m}${d}-${rand}`;
}

function sanitizeRtdbKey(key: string): string {
  return key.replace(/[.#$\[\]\/]/g, '_');
}

export function normalizeNotifyPhone(phone?: string | null): string | null {
  if (!phone) return null;
  let digits = String(phone).replace(/\D+/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  }
  if (digits.length < 9 || digits.length > 16) {
    throw new SubscriptionServiceError(
      'Format nomor WhatsApp notifikasi tidak valid (gunakan format 08xxx atau 628xxx).',
      400
    );
  }
  return digits;
}

export function addBillingPeriod(baseDate: Date, billed: TarifBilledCycle, qty: number): Date {
  const safeQty = Math.max(1, Math.floor(qty));
  const result = new Date(baseDate.getTime());

  if (billed === 'yearly') {
    const targetMonth = result.getUTCMonth();
    const targetDay = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCFullYear(result.getUTCFullYear() + safeQty);
    const lastDay = new Date(Date.UTC(result.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(targetDay, lastDay));
    return result;
  }

  // Monthly: aman terhadap akhir bulan (mis. 31 Jan + 1 bln -> 28/29 Feb)
  const targetDay = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + safeQty);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)
  ).getUTCDate();
  result.setUTCDate(Math.min(targetDay, lastDay));
  return result;
}

function buildTarifSnapshot(tarif: TarifAppRecord): TarifSnapshot {
  return {
    name: tarif.name,
    price: tarif.price,
    unit: tarif.unit,
    billed: tarif.billed,
    limits: { ...tarif.limits },
  };
}

function defaultReminderState(periodEnd: string | null = null): ReminderState {
  return {
    period_end: periodEnd,
    h7: false,
    h3: false,
    h1: false,
  };
}

function normalizeSubscriptionRecord(
  id: string,
  val: Partial<SubscriptionRecord>
): SubscriptionRecord {
  const status: SubscriptionStatus = SUBSCRIPTION_STATUSES.includes(
    val.status as SubscriptionStatus
  )
    ? (val.status as SubscriptionStatus)
    : 'pending_payment';

  return {
    id: val.id || id,
    user_id: val.user_id || '',
    nama_langganan: (val.nama_langganan || 'Langganan').trim(),
    tarif_id: val.tarif_id || '',
    tarif_snapshot: val.tarif_snapshot || {
      name: 'Unknown Plan',
      price: 0,
      unit: 'IDR',
      billed: 'monthly',
      limits: {
        max_sessions: null,
        max_messages_per_month: null,
        max_api_keys: null,
        allow_broadcast: true,
      },
    },
    status,
    start_periode: val.start_periode ?? null,
    end_periode: val.end_periode ?? null,
    last_invoice_id: val.last_invoice_id ?? null,
    notify_phone: val.notify_phone ?? null,
    reminder_state: val.reminder_state || defaultReminderState(val.end_periode ?? null),
    activated_at: val.activated_at ?? null,
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || val.created_at || new Date(0).toISOString(),
  };
}

function normalizeInvoiceRecord(id: string, val: Partial<InvoiceRecord>): InvoiceRecord {
  const status: InvoiceStatus = INVOICE_STATUSES.includes(val.status as InvoiceStatus)
    ? (val.status as InvoiceStatus)
    : 'unpaid';
  const type: InvoiceType = INVOICE_TYPES.includes(val.type as InvoiceType)
    ? (val.type as InvoiceType)
    : 'initial';

  return {
    id: val.id || id,
    invoice_number: val.invoice_number || id,
    subscription_id: val.subscription_id || '',
    user_id: val.user_id || '',
    type,
    tarif_id: val.tarif_id || '',
    tarif_snapshot: val.tarif_snapshot || {
      name: 'Unknown Plan',
      price: 0,
      unit: 'IDR',
      billed: 'monthly',
      limits: {
        max_sessions: null,
        max_messages_per_month: null,
        max_api_keys: null,
        allow_broadcast: true,
      },
    },
    qty: typeof val.qty === 'number' && val.qty >= 1 ? Math.floor(val.qty) : 1,
    unit_price: typeof val.unit_price === 'number' ? val.unit_price : 0,
    subtotal: typeof val.subtotal === 'number' ? val.subtotal : 0,
    discount_amount: typeof val.discount_amount === 'number' ? Math.max(0, Math.round(val.discount_amount)) : 0,
    voucher_code: typeof val.voucher_code === 'string' && val.voucher_code.trim() ? val.voucher_code.trim() : null,
    voucher_snapshot: val.voucher_snapshot ?? null,
    tax_amount: typeof val.tax_amount === 'number' ? val.tax_amount : 0,
    total_amount: typeof val.total_amount === 'number' ? val.total_amount : 0,
    currency: val.currency || 'IDR',
    status,
    applied_start_periode: val.applied_start_periode ?? null,
    applied_end_periode: val.applied_end_periode ?? null,
    midtrans: val.midtrans ?? null,
    issued_at: val.issued_at || val.created_at || new Date(0).toISOString(),
    due_at: val.due_at || new Date(0).toISOString(),
    paid_at: val.paid_at ?? null,
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || val.created_at || new Date(0).toISOString(),
  };
}

async function withInvoiceLock<T>(invoiceId: string, task: () => Promise<T>): Promise<T> {
  const lockKey = `${INVOICE_LOCK_PREFIX}${invoiceId}`;
  const token = crypto.randomBytes(8).toString('hex');
  let acquiredRedis = false;

  try {
    const res = await redisConnection.set(lockKey, token, 'EX', 30, 'NX');
    if (res === 'OK') {
      acquiredRedis = true;
    } else {
      throw new SubscriptionServiceError(
        'Invoice sedang diproses oleh permintaan lain. Coba lagi beberapa detik.',
        409
      );
    }
  } catch (error) {
    if (error instanceof SubscriptionServiceError) throw error;
    // Fallback in-memory lock jika Redis tidak terjangkau
    if (inMemoryLocks.has(invoiceId)) {
      throw new SubscriptionServiceError(
        'Invoice sedang diproses oleh permintaan lain. Coba lagi beberapa detik.',
        409
      );
    }
    inMemoryLocks.add(invoiceId);
  }

  try {
    return await task();
  } finally {
    if (acquiredRedis) {
      try {
        const current = await redisConnection.get(lockKey);
        if (current === token) {
          await redisConnection.del(lockKey);
        }
      } catch {
        // ignore unlock error; TTL 30s will expire
      }
    } else {
      inMemoryLocks.delete(invoiceId);
    }
  }
}

function formatRupiah(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

function formatDateId(iso: string | null): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: config.reports.timezone || 'Asia/Jakarta',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

async function sendSubscriptionWhatsAppNotice(
  notifyPhone: string | null | undefined,
  text: string
): Promise<boolean> {
  if (!notifyPhone) return false;
  const senderUserId = config.subscription.notifySessionUserId;
  if (!senderUserId || !whatsAppCore.isReady(senderUserId)) {
    return false;
  }

  try {
    const jid = `${notifyPhone}@s.whatsapp.net`;
    await messageQueue.add('subscription-notice', {
      userId: senderUserId,
      type: 'text',
      to: jid,
      text,
    });
    return true;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error, notifyPhone },
      'Failed to enqueue subscription WhatsApp notification'
    );
    return false;
  }
}

async function fetchSubscriptionRaw(id: string): Promise<SubscriptionRecord | null> {
  const db = requireDb();
  const snap = await db.ref(`${SUBSCRIPTIONS_PATH}/${id}`).get();
  const val = snap.val() as Partial<SubscriptionRecord> | null;
  if (!val) return null;
  return normalizeSubscriptionRecord(id, val);
}

async function fetchInvoiceRaw(id: string): Promise<InvoiceRecord | null> {
  const db = requireDb();
  const snap = await db.ref(`${INVOICES_PATH}/${id}`).get();
  const val = snap.val() as Partial<InvoiceRecord> | null;
  if (!val) return null;
  return normalizeInvoiceRecord(id, val);
}

async function fetchInvoicesForSubscription(subscriptionId: string): Promise<InvoiceRecord[]> {
  const db = requireDb();
  const idxSnap = await db.ref(`${SUBSCRIPTION_INVOICES_PATH}/${subscriptionId}`).get();
  const idxVal = idxSnap.val() as Record<string, boolean> | null;
  if (!idxVal) return [];

  const invoiceIds = Object.keys(idxVal);
  const invoices = await Promise.all(invoiceIds.map((invId) => fetchInvoiceRaw(invId)));
  return invoices
    .filter((item): item is InvoiceRecord => item !== null)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function isInvoiceStillPayable(invoice: InvoiceRecord, nowMs = Date.now()): boolean {
  if (invoice.status !== 'unpaid' && invoice.status !== 'pending') {
    return false;
  }
  const dueMs = Date.parse(invoice.due_at);
  return !Number.isNaN(dueMs) && dueMs > nowMs;
}

function assertTarifEligibleForCheckout(tarif: TarifAppRecord): void {
  if (!tarif.is_active) {
    throw new SubscriptionServiceError('Paket tarif tidak aktif atau tidak tersedia.', 404);
  }
  if (tarif.unit !== 'IDR') {
    throw new SubscriptionServiceError(
      `Pembayaran otomatis Midtrans hanya mendukung mata uang IDR (paket ini menggunakan ${tarif.unit}). Silakan hubungi admin.`,
      400
    );
  }
}

export async function hasUserActiveSubscription(userId: string): Promise<boolean> {
  const db = getFirebaseDatabase();
  if (!db) return true;

  const idxSnap = await db.ref(`${USER_SUBSCRIPTIONS_PATH}/${userId}`).get();
  const idxVal = idxSnap.val() as Record<string, boolean> | null;
  if (!idxVal) return false;

  const subIds = Object.keys(idxVal);
  if (subIds.length === 0) return false;

  const fetched = await Promise.all(subIds.map((subId) => fetchSubscriptionRaw(subId)));
  const nowMs = Date.now();

  return fetched.some((sub) => {
    if (!sub) return false;
    if ((sub.status !== 'active' && sub.status !== 'trial') || !sub.end_periode) return false;
    const endMs = Date.parse(sub.end_periode);
    return !Number.isNaN(endMs) && endMs > nowMs;
  });
}

export async function listSubscriptions(options: {
  userId: string;
  isAdmin: boolean;
  scope?: 'mine' | 'all';
  status?: SubscriptionStatus;
  search?: string;
}): Promise<SubscriptionWithLastInvoice[]> {
  const db = requireDb();
  const showAll = options.isAdmin && options.scope === 'all';
  let items: SubscriptionRecord[] = [];

  if (showAll) {
    const snap = await db.ref(SUBSCRIPTIONS_PATH).get();
    snap.forEach((child) => {
      const val = child.val() as Partial<SubscriptionRecord> | null;
      if (!val || !child.key) return;
      items.push(normalizeSubscriptionRecord(child.key, val));
    });
  } else {
    const idxSnap = await db.ref(`${USER_SUBSCRIPTIONS_PATH}/${options.userId}`).get();
    const idxVal = idxSnap.val() as Record<string, boolean> | null;
    if (idxVal) {
      const subIds = Object.keys(idxVal);
      const fetched = await Promise.all(subIds.map((subId) => fetchSubscriptionRaw(subId)));
      items = fetched.filter((item): item is SubscriptionRecord => item !== null);
    }
  }

  const searchLower = options.search?.trim().toLowerCase();
  const filtered = items.filter((sub) => {
    if (options.status && sub.status !== options.status) return false;
    if (searchLower) {
      const hay = `${sub.nama_langganan} ${sub.tarif_snapshot.name} ${sub.id} ${sub.user_id}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  const enriched = await Promise.all(
    filtered.map(async (sub): Promise<SubscriptionWithLastInvoice> => {
      const [lastInvoice, invIdxSnap] = await Promise.all([
        sub.last_invoice_id ? fetchInvoiceRaw(sub.last_invoice_id) : Promise.resolve(null),
        db.ref(`${SUBSCRIPTION_INVOICES_PATH}/${sub.id}`).get(),
      ]);
      const invCount = invIdxSnap.exists()
        ? Object.keys(invIdxSnap.val() as Record<string, boolean>).length
        : 0;
      return {
        ...sub,
        last_invoice: lastInvoice,
        invoice_count: invCount,
      };
    })
  );

  return enriched;
}

export async function getSubscriptionDetail(
  id: string,
  options: { userId: string; isAdmin: boolean }
): Promise<SubscriptionDetail> {
  const sub = await fetchSubscriptionRaw(id);
  if (!sub) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }
  if (!options.isAdmin && sub.user_id !== options.userId) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  const invoices = await fetchInvoicesForSubscription(sub.id);
  return {
    ...sub,
    invoices,
  };
}

export async function hasUserClaimedTrial(userId: string): Promise<boolean> {
  const db = getFirebaseDatabase();
  if (!db) return false;
  const snap = await db.ref(`${USER_TRIAL_CLAIMED_PATH}/${userId}`).get();
  return snap.exists();
}

export async function createSubscription(
  input: CreateSubscriptionInput,
  actor: SubscriptionActor
): Promise<CreateSubscriptionResult> {
  const db = requireDb();
  const tarif = await getTarifById(input.tarif_id, { includeInactive: false });
  assertTarifEligibleForCheckout(tarif);

  const useTrial = Boolean(input.use_trial);
  if (useTrial) {
    if (!tarif.trial_days || tarif.trial_days <= 0) {
      throw new SubscriptionServiceError(
        `Paket "${tarif.name}" tidak menyediakan masa Free Trial.`,
        400
      );
    }
    if (!actor.isSuperAdmin) {
      const alreadyClaimed = await hasUserClaimedTrial(actor.id);
      if (alreadyClaimed) {
        throw new SubscriptionServiceError(
          'Akun Anda sudah pernah menggunakan masa Free Trial. Silakan lanjutkan dengan pembayaran normal.',
          409
        );
      }
    }
  }

  const rawVoucherCode = input.voucher_code?.trim() || null;
  if (useTrial && rawVoucherCode) {
    throw new SubscriptionServiceError(
      'Kode voucher tidak dapat digunakan bersamaan dengan mode Free Trial.',
      400
    );
  }

  const qty = useTrial ? 1 : Math.floor(input.qty);
  const unitPrice = useTrial ? 0 : Math.round(tarif.price);
  const subtotal = unitPrice * qty;
  const taxAmount = 0;
  const notifyPhone = normalizeNotifyPhone(input.notify_phone);

  const now = new Date();
  const nowIso = now.toISOString();
  const dueIso = new Date(
    now.getTime() + config.subscription.invoiceExpiryHours * 60 * 60 * 1000
  ).toISOString();

  const subId = generateSubscriptionId();
  const invId = generateInvoiceId();
  const invoiceNumber = generateInvoiceNumber(now);
  const snapshot = buildTarifSnapshot(tarif);
  const midtransPub = getMidtransPublicConfig();

  let voucherSnapshot: InvoiceVoucherSnapshot | null = null;
  let discountAmount = 0;
  if (!useTrial && rawVoucherCode) {
    voucherSnapshot = await reserveVoucherForInvoice({
      code: rawVoucherCode,
      userId: actor.id,
      tarif,
      qty,
      invoiceType: 'initial',
      subscriptionId: subId,
      invoiceId: invId,
      invoiceNumber,
    });
    discountAmount = voucherSnapshot.discount_amount;
  }

  const totalAmount = Math.max(0, subtotal - discountAmount + taxAmount);

  let invoiceStatus: InvoiceStatus = 'unpaid';
  let invoiceType: InvoiceType = useTrial ? 'trial' : 'initial';
  let subStatus: SubscriptionStatus = 'pending_payment';
  let startPeriode: string | null = null;
  let endPeriode: string | null = null;
  let activatedAt: string | null = null;
  let paidAt: string | null = null;
  let midtransInfo: MidtransPaymentInfo | null = null;
  let payment: PaymentPayload;

  if (useTrial) {
    const endDate = new Date(now.getTime() + tarif.trial_days * 24 * 60 * 60 * 1000);
    invoiceStatus = 'paid';
    subStatus = 'trial';
    startPeriode = nowIso;
    endPeriode = endDate.toISOString();
    activatedAt = nowIso;
    paidAt = nowIso;
    payment = {
      provider: 'free',
      client_key: null,
      snap_js_url: midtransPub.snap_js_url,
      snap_token: null,
      redirect_url: null,
    };
  } else if (totalAmount === 0) {
    // Paket gratis atau diskon voucher 100%: langsung aktif tanpa memanggil Midtrans
    const endDate = addBillingPeriod(now, tarif.billed, qty);
    invoiceStatus = 'paid';
    subStatus = 'active';
    startPeriode = nowIso;
    endPeriode = endDate.toISOString();
    activatedAt = nowIso;
    paidAt = nowIso;
    payment = {
      provider: 'free',
      client_key: null,
      snap_js_url: midtransPub.snap_js_url,
      snap_token: null,
      redirect_url: null,
    };
  } else {
    let snap;
    try {
      snap = await createSnapTransaction({
        orderId: invoiceNumber,
        grossAmount: totalAmount,
        item: {
          id: tarif.id,
          name: `${tarif.name} (${tarif.billed === 'yearly' ? 'Tahunan' : 'Bulanan'})`,
          price: unitPrice,
          quantity: qty,
        },
        discount:
          voucherSnapshot && discountAmount > 0
            ? { code: voucherSnapshot.code, amount: discountAmount }
            : null,
        customer: {
          name: actor.name || actor.username,
          email: actor.email,
          phone: notifyPhone,
        },
        expiryHours: config.subscription.invoiceExpiryHours,
        finishUrl: `${config.subscription.appBaseUrl}/subscriptions/${subId}?invoice=${invId}`,
      });
    } catch (err) {
      if (voucherSnapshot) {
        await releaseVoucherUsageByInvoice(invId, 'midtrans_error');
      }
      throw err;
    }

    midtransInfo = {
      order_id: invoiceNumber,
      snap_token: snap.token,
      snap_redirect_url: snap.redirect_url,
      transaction_id: null,
      payment_type: null,
      transaction_status: 'unpaid',
      fraud_status: null,
      settlement_time: null,
      last_webhook_at: null,
    };

    payment = {
      provider: 'midtrans',
      client_key: midtransPub.client_key,
      snap_js_url: midtransPub.snap_js_url,
      snap_token: snap.token,
      redirect_url: snap.redirect_url,
    };
  }

  const subscription: SubscriptionRecord = {
    id: subId,
    user_id: actor.id,
    nama_langganan: input.nama_langganan.trim(),
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    status: subStatus,
    start_periode: startPeriode,
    end_periode: endPeriode,
    last_invoice_id: invId,
    notify_phone: notifyPhone,
    reminder_state: defaultReminderState(endPeriode),
    activated_at: activatedAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const invoice: InvoiceRecord = {
    id: invId,
    invoice_number: invoiceNumber,
    subscription_id: subId,
    user_id: actor.id,
    type: invoiceType,
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    qty,
    unit_price: unitPrice,
    subtotal,
    discount_amount: discountAmount,
    voucher_code: voucherSnapshot?.code ?? null,
    voucher_snapshot: voucherSnapshot,
    tax_amount: taxAmount,
    total_amount: totalAmount,
    currency: 'IDR',
    status: invoiceStatus,
    applied_start_periode: startPeriode,
    applied_end_periode: endPeriode,
    midtrans: midtransInfo,
    issued_at: nowIso,
    due_at: dueIso,
    paid_at: paidAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const updates: Record<string, unknown> = {
    [`${SUBSCRIPTIONS_PATH}/${subId}`]: subscription,
    [`${USER_SUBSCRIPTIONS_PATH}/${actor.id}/${subId}`]: true,
    [`${TARIF_SUBSCRIPTIONS_PATH}/${tarif.id}/${subId}`]: true,
    [`${INVOICES_PATH}/${invId}`]: invoice,
    [`${SUBSCRIPTION_INVOICES_PATH}/${subId}/${invId}`]: true,
    [`${USER_INVOICES_PATH}/${actor.id}/${invId}`]: true,
    [`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(invoiceNumber)}`]: invId,
  };

  if (useTrial) {
    updates[`${USER_TRIAL_CLAIMED_PATH}/${actor.id}`] = {
      subscription_id: subId,
      tarif_id: tarif.id,
      trial_days: tarif.trial_days,
      claimed_at: nowIso,
    };
  }

  try {
    await db.ref().update(updates);
  } catch (err) {
    if (voucherSnapshot) {
      await releaseVoucherUsageByInvoice(invId, 'db_error');
    }
    throw err;
  }

  if (voucherSnapshot && invoiceStatus === 'paid') {
    await redeemVoucherUsageByInvoice(invId);
  }

  logger.info(
    {
      userId: actor.id,
      subscriptionId: subId,
      invoiceId: invId,
      invoiceNumber,
      tarifId: tarif.id,
      qty,
      totalAmount,
      status: subStatus,
    },
    'Subscription and initial invoice created'
  );

  if (notifyPhone) {
    const periodLabel = useTrial
      ? `Free Trial ${tarif.trial_days} hari`
      : tarif.billed === 'yearly'
        ? `${qty} tahun`
        : `${qty} bulan`;
    if (subStatus === 'trial' || subStatus === 'active') {
      void sendSubscriptionWhatsAppNotice(
        notifyPhone,
        `Halo ${actor.name},\n\nLangganan *${subscription.nama_langganan}* (${tarif.name}, ${periodLabel}) telah *${subStatus === 'trial' ? 'AKTIF (FREE TRIAL)' : 'AKTIF'}*.\nMasa berlaku: ${formatDateId(startPeriode)} s/d ${formatDateId(endPeriode)}.\nNo. Invoice: ${invoiceNumber}`
      );
    } else {
      void sendSubscriptionWhatsAppNotice(
        notifyPhone,
        `Halo ${actor.name},\n\nInvoice langganan *${subscription.nama_langganan}* telah diterbitkan.\nPaket: ${tarif.name} (${periodLabel})\nNo. Invoice: ${invoiceNumber}\nTotal Tagihan: *${formatRupiah(totalAmount)}*\nBatas Bayar: ${formatDateId(dueIso)}\n${midtransInfo?.snap_redirect_url ? `\nLink Pembayaran:\n${midtransInfo.snap_redirect_url}` : ''}`
      );
    }
  }

  return { subscription, invoice, payment };
}

export async function updateSubscription(
  id: string,
  input: { nama_langganan?: string; notify_phone?: string | null },
  actor: SubscriptionActor
): Promise<SubscriptionRecord> {
  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }
  if (!actor.isSuperAdmin && existing.user_id !== actor.id) {
    throw new SubscriptionServiceError('Anda tidak memiliki izin mengubah langganan ini.', 403);
  }

  const nextName =
    input.nama_langganan !== undefined ? input.nama_langganan.trim() : existing.nama_langganan;
  const nextPhone =
    input.notify_phone !== undefined
      ? normalizeNotifyPhone(input.notify_phone)
      : existing.notify_phone;

  const updated: SubscriptionRecord = {
    ...existing,
    nama_langganan: nextName,
    notify_phone: nextPhone,
    updated_at: new Date().toISOString(),
  };

  await db.ref(`${SUBSCRIPTIONS_PATH}/${id}`).set(updated);
  return updated;
}

export async function renewSubscription(
  id: string,
  input: RenewSubscriptionInput,
  actor: SubscriptionActor
): Promise<CreateSubscriptionResult> {
  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }
  if (!actor.isSuperAdmin && existing.user_id !== actor.id) {
    throw new SubscriptionServiceError('Anda tidak memiliki izin memperpanjang langganan ini.', 403);
  }
  if (existing.status === 'suspended') {
    throw new SubscriptionServiceError(
      'Langganan sedang ditangguhkan (suspended). Hubungi admin untuk informasi lebih lanjut.',
      403
    );
  }

  // Single Active Invoice Policy: cek apakah masih ada invoice unpaid/pending aktif
  const existingInvoices = await fetchInvoicesForSubscription(existing.id);
  const now = new Date();
  const activeInvoices = existingInvoices.filter((inv) => isInvoiceStillPayable(inv, now.getTime()));

  if (activeInvoices.length > 0 && !input.replace_pending_invoice) {
    const activeInv = activeInvoices[0];
    throw new SubscriptionServiceError(
      `Langganan ini masih memiliki tagihan aktif (${activeInv.invoice_number}). Lanjutkan pembayaran tagihan tersebut atau batalkan untuk membuat invoice baru.`,
      409,
      {
        active_invoice_id: activeInv.id,
        active_invoice_number: activeInv.invoice_number,
      }
    );
  }

  const targetTarifId = input.tarif_id || existing.tarif_id;
  const tarif = await getTarifById(targetTarifId, { includeInactive: false });
  assertTarifEligibleForCheckout(tarif);

  // Jika replace_pending_invoice === true, batalkan invoice aktif lama terlebih dahulu
  const cancelUpdates: Record<string, unknown> = {};
  const replacedInvoiceIds: string[] = [];
  if (activeInvoices.length > 0 && input.replace_pending_invoice) {
    const nowIso = now.toISOString();
    for (const oldInv of activeInvoices) {
      cancelUpdates[`${INVOICES_PATH}/${oldInv.id}/status`] = 'cancelled';
      cancelUpdates[`${INVOICES_PATH}/${oldInv.id}/updated_at`] = nowIso;
      replacedInvoiceIds.push(oldInv.id);
      if (oldInv.midtrans?.order_id) {
        void cancelMidtransTransaction(oldInv.midtrans.order_id);
      }
    }
  }

  const qty = Math.floor(input.qty);
  const unitPrice = Math.round(tarif.price);
  const subtotal = unitPrice * qty;
  const taxAmount = 0;

  const nowIso = now.toISOString();
  const dueIso = new Date(
    now.getTime() + config.subscription.invoiceExpiryHours * 60 * 60 * 1000
  ).toISOString();

  const invId = generateInvoiceId();
  const invoiceNumber = generateInvoiceNumber(now);
  const snapshot = buildTarifSnapshot(tarif);
  const invoiceType: InvoiceType = existing.activated_at ? 'renewal' : 'initial';
  const midtransPub = getMidtransPublicConfig();

  // Lepaskan kuota voucher dari invoice lama terlebih dahulu agar user bisa memakai voucher yang sama pada invoice pengganti
  for (const oldInvId of replacedInvoiceIds) {
    await releaseVoucherUsageByInvoice(oldInvId, 'replaced');
  }

  const rawVoucherCode = input.voucher_code?.trim() || null;
  let voucherSnapshot: InvoiceVoucherSnapshot | null = null;
  let discountAmount = 0;
  if (rawVoucherCode) {
    voucherSnapshot = await reserveVoucherForInvoice({
      code: rawVoucherCode,
      userId: existing.user_id,
      tarif,
      qty,
      invoiceType,
      subscriptionId: existing.id,
      invoiceId: invId,
      invoiceNumber,
    });
    discountAmount = voucherSnapshot.discount_amount;
  }

  const totalAmount = Math.max(0, subtotal - discountAmount + taxAmount);

  let invoiceStatus: InvoiceStatus = 'unpaid';
  let nextSubStatus: SubscriptionStatus =
    existing.status === 'cancelled' ? 'pending_payment' : existing.status;
  let nextStart = existing.start_periode;
  let nextEnd = existing.end_periode;
  let nextActivatedAt = existing.activated_at;
  let appliedStart: string | null = null;
  let appliedEnd: string | null = null;
  let paidAt: string | null = null;
  let midtransInfo: MidtransPaymentInfo | null = null;
  let payment: PaymentPayload;

  if (totalAmount === 0) {
    const existingEndMs = existing.end_periode ? Date.parse(existing.end_periode) : 0;
    const isStillActive =
      (existing.status === 'active' || existing.status === 'trial') &&
      !Number.isNaN(existingEndMs) &&
      existingEndMs > now.getTime();
    const baseDate = isStillActive ? new Date(existingEndMs) : now;
    const newEndIso = addBillingPeriod(baseDate, tarif.billed, qty).toISOString();

    invoiceStatus = 'paid';
    nextSubStatus = 'active';
    nextStart = isStillActive && existing.start_periode ? existing.start_periode : nowIso;
    nextEnd = newEndIso;
    nextActivatedAt = existing.activated_at || nowIso;
    appliedStart = isStillActive ? new Date(existingEndMs).toISOString() : nowIso;
    appliedEnd = newEndIso;
    paidAt = nowIso;

    payment = {
      provider: 'free',
      client_key: null,
      snap_js_url: midtransPub.snap_js_url,
      snap_token: null,
      redirect_url: null,
    };
  } else {
    let snap;
    try {
      snap = await createSnapTransaction({
        orderId: invoiceNumber,
        grossAmount: totalAmount,
        item: {
          id: tarif.id,
          name: `${invoiceType === 'renewal' ? 'Perpanjang ' : ''}${tarif.name}`,
          price: unitPrice,
          quantity: qty,
        },
        discount:
          voucherSnapshot && discountAmount > 0
            ? { code: voucherSnapshot.code, amount: discountAmount }
            : null,
        customer: {
          name: actor.name || actor.username,
          email: actor.email,
          phone: existing.notify_phone,
        },
        expiryHours: config.subscription.invoiceExpiryHours,
        finishUrl: `${config.subscription.appBaseUrl}/subscriptions/${existing.id}?invoice=${invId}`,
      });
    } catch (err) {
      if (voucherSnapshot) {
        await releaseVoucherUsageByInvoice(invId, 'midtrans_error');
      }
      throw err;
    }

    midtransInfo = {
      order_id: invoiceNumber,
      snap_token: snap.token,
      snap_redirect_url: snap.redirect_url,
      transaction_id: null,
      payment_type: null,
      transaction_status: 'unpaid',
      fraud_status: null,
      settlement_time: null,
      last_webhook_at: null,
    };

    payment = {
      provider: 'midtrans',
      client_key: midtransPub.client_key,
      snap_js_url: midtransPub.snap_js_url,
      snap_token: snap.token,
      redirect_url: snap.redirect_url,
    };
  }

  const updatedSub: SubscriptionRecord = {
    ...existing,
    tarif_id: tarif.id,
    tarif_snapshot: totalAmount === 0 ? snapshot : existing.tarif_snapshot,
    status: nextSubStatus,
    start_periode: nextStart,
    end_periode: nextEnd,
    last_invoice_id: invId,
    reminder_state:
      totalAmount === 0 ? defaultReminderState(nextEnd) : existing.reminder_state,
    activated_at: nextActivatedAt,
    updated_at: nowIso,
  };

  const invoice: InvoiceRecord = {
    id: invId,
    invoice_number: invoiceNumber,
    subscription_id: existing.id,
    user_id: existing.user_id,
    type: invoiceType,
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    qty,
    unit_price: unitPrice,
    subtotal,
    discount_amount: discountAmount,
    voucher_code: voucherSnapshot?.code ?? null,
    voucher_snapshot: voucherSnapshot,
    tax_amount: taxAmount,
    total_amount: totalAmount,
    currency: 'IDR',
    status: invoiceStatus,
    applied_start_periode: appliedStart,
    applied_end_periode: appliedEnd,
    midtrans: midtransInfo,
    issued_at: nowIso,
    due_at: dueIso,
    paid_at: paidAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const updates: Record<string, unknown> = {
    ...cancelUpdates,
    [`${SUBSCRIPTIONS_PATH}/${existing.id}`]: updatedSub,
    [`${TARIF_SUBSCRIPTIONS_PATH}/${tarif.id}/${existing.id}`]: true,
    [`${INVOICES_PATH}/${invId}`]: invoice,
    [`${SUBSCRIPTION_INVOICES_PATH}/${existing.id}/${invId}`]: true,
    [`${USER_INVOICES_PATH}/${existing.user_id}/${invId}`]: true,
    [`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(invoiceNumber)}`]: invId,
  };

  try {
    await db.ref().update(updates);
  } catch (err) {
    if (voucherSnapshot) {
      await releaseVoucherUsageByInvoice(invId, 'db_error');
    }
    throw err;
  }

  if (voucherSnapshot && invoiceStatus === 'paid') {
    await redeemVoucherUsageByInvoice(invId);
  }

  logger.info(
    {
      userId: actor.id,
      subscriptionId: existing.id,
      invoiceId: invId,
      invoiceNumber,
      invoiceType,
      qty,
      totalAmount,
    },
    'Renewal/replacement invoice created'
  );

  if (existing.notify_phone) {
    const periodLabel = tarif.billed === 'yearly' ? `${qty} tahun` : `${qty} bulan`;
    if (invoiceStatus === 'paid') {
      void sendSubscriptionWhatsAppNotice(
        existing.notify_phone,
        `Halo ${actor.name},\n\nPerpanjangan langganan *${existing.nama_langganan}* (${tarif.name}, ${periodLabel}) berhasil.\nMasa berlaku baru s/d: *${formatDateId(nextEnd)}*.`
      );
    } else {
      void sendSubscriptionWhatsAppNotice(
        existing.notify_phone,
        `Halo ${actor.name},\n\nInvoice ${invoiceType === 'renewal' ? 'perpanjangan' : 'baru'} untuk *${existing.nama_langganan}* telah terbit.\nNo. Invoice: ${invoiceNumber}\nTotal: *${formatRupiah(totalAmount)}*\nBatas Bayar: ${formatDateId(dueIso)}\n${midtransInfo?.snap_redirect_url ? `\nLink Pembayaran:\n${midtransInfo.snap_redirect_url}` : ''}`
      );
    }
  }

  return { subscription: updatedSub, invoice, payment };
}

export async function cancelPendingSubscription(
  id: string,
  actor: SubscriptionActor
): Promise<SubscriptionRecord> {
  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }
  if (!actor.isSuperAdmin && existing.user_id !== actor.id) {
    throw new SubscriptionServiceError('Anda tidak memiliki izin membatalkan langganan ini.', 403);
  }
  if (existing.status !== 'pending_payment') {
    throw new SubscriptionServiceError(
      'Hanya langganan dengan status Menunggu Pembayaran yang dapat dibatalkan.',
      400
    );
  }

  const nowIso = new Date().toISOString();
  const invoices = await fetchInvoicesForSubscription(existing.id);
  const updates: Record<string, unknown> = {
    [`${SUBSCRIPTIONS_PATH}/${existing.id}/status`]: 'cancelled',
    [`${SUBSCRIPTIONS_PATH}/${existing.id}/updated_at`]: nowIso,
  };

  const cancelledInvIds: string[] = [];
  for (const inv of invoices) {
    if (inv.status === 'unpaid' || inv.status === 'pending') {
      updates[`${INVOICES_PATH}/${inv.id}/status`] = 'cancelled';
      updates[`${INVOICES_PATH}/${inv.id}/updated_at`] = nowIso;
      cancelledInvIds.push(inv.id);
      if (inv.midtrans?.order_id) {
        void cancelMidtransTransaction(inv.midtrans.order_id);
      }
    }
  }

  await db.ref().update(updates);
  for (const invId of cancelledInvIds) {
    await releaseVoucherUsageByInvoice(invId, 'cancelled');
  }
  return {
    ...existing,
    status: 'cancelled',
    updated_at: nowIso,
  };
}

export async function listInvoices(options: {
  userId: string;
  isAdmin: boolean;
  scope?: 'mine' | 'all';
  subscriptionId?: string;
  status?: InvoiceStatus;
  search?: string;
}): Promise<InvoiceWithSubscription[]> {
  const db = requireDb();
  let items: InvoiceRecord[] = [];
  const subNameCache = new Map<string, string | null>();

  if (options.subscriptionId) {
    const sub = await fetchSubscriptionRaw(options.subscriptionId);
    if (!sub) {
      throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
    }
    if (!options.isAdmin && sub.user_id !== options.userId) {
      throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
    }
    subNameCache.set(sub.id, sub.nama_langganan);
    items = await fetchInvoicesForSubscription(sub.id);
  } else if (options.isAdmin && options.scope === 'all') {
    const snap = await db.ref(INVOICES_PATH).get();
    snap.forEach((child) => {
      const val = child.val() as Partial<InvoiceRecord> | null;
      if (!val || !child.key) return;
      items.push(normalizeInvoiceRecord(child.key, val));
    });
  } else {
    const idxSnap = await db.ref(`${USER_INVOICES_PATH}/${options.userId}`).get();
    const idxVal = idxSnap.val() as Record<string, boolean> | null;
    if (idxVal) {
      const ids = Object.keys(idxVal);
      const fetched = await Promise.all(ids.map((invId) => fetchInvoiceRaw(invId)));
      items = fetched.filter((item): item is InvoiceRecord => item !== null);
    }
  }

  const uniqueSubIds = Array.from(
    new Set(items.map((inv) => inv.subscription_id).filter((sid) => sid && !subNameCache.has(sid)))
  );
  await Promise.all(
    uniqueSubIds.map(async (sid) => {
      const sub = await fetchSubscriptionRaw(sid);
      subNameCache.set(sid, sub?.nama_langganan ?? null);
    })
  );

  const enriched: InvoiceWithSubscription[] = items.map((inv) => ({
    ...inv,
    subscription_name: subNameCache.get(inv.subscription_id) ?? null,
  }));

  const searchLower = options.search?.trim().toLowerCase();
  const filtered = enriched.filter((inv) => {
    if (options.status && inv.status !== options.status) return false;
    if (searchLower) {
      const hay = [
        inv.invoice_number,
        inv.id,
        inv.subscription_name || '',
        inv.tarif_snapshot?.name || '',
        inv.midtrans?.payment_type || '',
        inv.user_id,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return filtered;
}

export async function getInvoiceById(
  id: string,
  options: { userId: string; isAdmin: boolean }
): Promise<InvoiceRecord> {
  const inv = await fetchInvoiceRaw(id);
  if (!inv) {
    throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
  }
  if (!options.isAdmin && inv.user_id !== options.userId) {
    throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
  }
  return inv;
}

export async function getInvoicePaymentInfo(
  id: string,
  actor: SubscriptionActor
): Promise<{ invoice: InvoiceRecord; payment: PaymentPayload }> {
  const inv = await fetchInvoiceRaw(id);
  if (!inv) {
    throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
  }
  if (!actor.isSuperAdmin && inv.user_id !== actor.id) {
    throw new SubscriptionServiceError('Anda tidak memiliki izin membayar invoice ini.', 403);
  }
  if (inv.status === 'paid') {
    throw new SubscriptionServiceError('Invoice ini sudah lunas.', 400);
  }
  if (!isInvoiceStillPayable(inv)) {
    throw new SubscriptionServiceError(
      'Invoice sudah kadaluarsa atau dibatalkan. Silakan terbitkan invoice baru pada langganan terkait.',
      400
    );
  }
  if (!inv.midtrans?.snap_token) {
    throw new SubscriptionServiceError('Token pembayaran Midtrans tidak tersedia untuk invoice ini.', 400);
  }

  const pub = getMidtransPublicConfig();
  return {
    invoice: inv,
    payment: {
      provider: 'midtrans',
      client_key: pub.client_key,
      snap_js_url: pub.snap_js_url,
      snap_token: inv.midtrans.snap_token,
      redirect_url: inv.midtrans.snap_redirect_url,
    },
  };
}

async function applyMidtransNotification(
  invoiceId: string,
  payload: MidtransNotificationPayload,
  source: 'webhook' | 'sync'
): Promise<{
  invoice: InvoiceRecord;
  subscription: SubscriptionRecord | null;
  activated: boolean;
}> {
  return await withInvoiceLock(invoiceId, async () => {
    const db = requireDb();
    const invoice = await fetchInvoiceRaw(invoiceId);
    if (!invoice) {
      throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
    }

    const mappedStatus = mapMidtransStatusToInvoiceStatus(
      payload.transaction_status,
      payload.fraud_status
    );
    const now = new Date();
    const nowIso = now.toISOString();

    const extracted = extractMidtransPaymentDetails(payload);
    const updatedMidtrans: MidtransPaymentInfo = {
      order_id: payload.order_id || invoice.midtrans?.order_id || invoice.invoice_number,
      payment_channel: invoice.midtrans?.payment_channel ?? null,
      snap_token: invoice.midtrans?.snap_token ?? null,
      snap_redirect_url: invoice.midtrans?.snap_redirect_url ?? null,
      transaction_id: payload.transaction_id || invoice.midtrans?.transaction_id || null,
      payment_type: payload.payment_type || invoice.midtrans?.payment_type || null,
      transaction_status: payload.transaction_status || invoice.midtrans?.transaction_status || null,
      fraud_status: payload.fraud_status || invoice.midtrans?.fraud_status || null,
      settlement_time: payload.settlement_time || invoice.midtrans?.settlement_time || null,
      last_webhook_at: nowIso,
      va_bank: extracted.va_bank || invoice.midtrans?.va_bank || null,
      va_number: extracted.va_number || invoice.midtrans?.va_number || null,
      biller_code: extracted.biller_code || invoice.midtrans?.biller_code || null,
      qr_string: extracted.qr_string || invoice.midtrans?.qr_string || null,
      qr_url: extracted.qr_url || invoice.midtrans?.qr_url || null,
      expiry_time: extracted.expiry_time || invoice.midtrans?.expiry_time || null,
    };

    // Idempotency guard: jika invoice sudah paid, jangan aktifkan/perpanjang ulang!
    if (invoice.status === 'paid') {
      if (mappedStatus === 'refunded') {
        const refundedInvoice: InvoiceRecord = {
          ...invoice,
          status: 'refunded',
          midtrans: updatedMidtrans,
          updated_at: nowIso,
        };
        await db.ref(`${INVOICES_PATH}/${invoice.id}`).set(refundedInvoice);
        logger.warn(
          { invoiceId: invoice.id, orderId: payload.order_id, source },
          'Paid invoice marked as refunded from Midtrans'
        );
        const sub = await fetchSubscriptionRaw(invoice.subscription_id);
        return { invoice: refundedInvoice, subscription: sub, activated: false };
      }

      // Perbarui metadata Midtrans ringan tanpa mengubah periode
      await db.ref(`${INVOICES_PATH}/${invoice.id}/midtrans`).set(updatedMidtrans);
      const sub = await fetchSubscriptionRaw(invoice.subscription_id);
      return { invoice: { ...invoice, midtrans: updatedMidtrans }, subscription: sub, activated: false };
    }

    if (!mappedStatus) {
      await db.ref(`${INVOICES_PATH}/${invoice.id}/midtrans`).set(updatedMidtrans);
      const sub = await fetchSubscriptionRaw(invoice.subscription_id);
      return { invoice: { ...invoice, midtrans: updatedMidtrans }, subscription: sub, activated: false };
    }

    const subscription = await fetchSubscriptionRaw(invoice.subscription_id);
    if (mappedStatus !== 'paid') {
      const nextInvoice: InvoiceRecord = {
        ...invoice,
        status: mappedStatus,
        midtrans: updatedMidtrans,
        updated_at: nowIso,
      };
      await db.ref(`${INVOICES_PATH}/${invoice.id}`).set(nextInvoice);
      if (mappedStatus === 'expired' || mappedStatus === 'failed') {
        await releaseVoucherUsageByInvoice(invoice.id, mappedStatus);
      }
      return { invoice: nextInvoice, subscription, activated: false };
    }

    // Status PAID -> Aktivasi / Perpanjang Langganan Otomatis!
    const paidAtIso = nowIso;
    let updatedSub: SubscriptionRecord | null = null;
    let appliedStart = paidAtIso;
    let appliedEnd = addBillingPeriod(now, invoice.tarif_snapshot.billed, invoice.qty).toISOString();

    const updates: Record<string, unknown> = {};

    if (subscription) {
      const existingEndMs = subscription.end_periode ? Date.parse(subscription.end_periode) : 0;
      const isStillActive =
        (subscription.status === 'active' || subscription.status === 'trial') &&
        !Number.isNaN(existingEndMs) &&
        existingEndMs > now.getTime();

      const baseDate = isStillActive ? new Date(existingEndMs) : now;
      appliedStart = isStillActive ? new Date(existingEndMs).toISOString() : paidAtIso;
      appliedEnd = addBillingPeriod(baseDate, invoice.tarif_snapshot.billed, invoice.qty).toISOString();

      const nextStartPeriode =
        isStillActive && subscription.start_periode ? subscription.start_periode : paidAtIso;

      updatedSub = {
        ...subscription,
        tarif_id: invoice.tarif_id,
        tarif_snapshot: invoice.tarif_snapshot,
        status: 'active',
        start_periode: nextStartPeriode,
        end_periode: appliedEnd,
        last_invoice_id: invoice.id,
        reminder_state: defaultReminderState(appliedEnd),
        activated_at: subscription.activated_at || paidAtIso,
        updated_at: nowIso,
      };

      updates[`${SUBSCRIPTIONS_PATH}/${subscription.id}`] = updatedSub;
      updates[`${TARIF_SUBSCRIPTIONS_PATH}/${invoice.tarif_id}/${subscription.id}`] = true;
    }

    const paidInvoice: InvoiceRecord = {
      ...invoice,
      status: 'paid',
      applied_start_periode: appliedStart,
      applied_end_periode: appliedEnd,
      midtrans: updatedMidtrans,
      paid_at: paidAtIso,
      updated_at: nowIso,
    };

    updates[`${INVOICES_PATH}/${invoice.id}`] = paidInvoice;
    await db.ref().update(updates);
    await redeemVoucherUsageByInvoice(invoice.id);

    logger.info(
      {
        invoiceId: invoice.id,
        orderId: payload.order_id,
        subscriptionId: subscription?.id,
        source,
        startPeriode: updatedSub?.start_periode,
        endPeriode: updatedSub?.end_periode,
      },
      'Invoice paid and subscription activated/extended automatically'
    );

    if (updatedSub?.notify_phone) {
      const periodLabel =
        invoice.tarif_snapshot.billed === 'yearly'
          ? `${invoice.qty} tahun`
          : `${invoice.qty} bulan`;
      void sendSubscriptionWhatsAppNotice(
        updatedSub.notify_phone,
        `Pembayaran *BERHASIL*! ✅\n\nLangganan: *${updatedSub.nama_langganan}*\nPaket: ${invoice.tarif_snapshot.name} (${periodLabel})\nNo. Invoice: ${invoice.invoice_number}\nTotal Dibayar: ${formatRupiah(invoice.total_amount)}\nStatus: *AKTIF*\nMasa Berlaku: ${formatDateId(updatedSub.start_periode)} s/d ${formatDateId(updatedSub.end_periode)}`
      );
    }

    return { invoice: paidInvoice, subscription: updatedSub, activated: true };
  });
}

export async function handleMidtransWebhook(
  payload: MidtransNotificationPayload
): Promise<{
  invoice: InvoiceRecord;
  subscription: SubscriptionRecord | null;
  activated: boolean;
}> {
  if (!payload?.order_id || !payload?.status_code || !payload?.gross_amount) {
    throw new SubscriptionServiceError('Payload webhook Midtrans tidak lengkap.', 400);
  }

  const validSig = verifyMidtransSignature(payload);
  if (!validSig) {
    logger.warn(
      { orderId: payload.order_id, statusCode: payload.status_code },
      'Rejected Midtrans webhook: invalid signature_key'
    );
    throw new SubscriptionServiceError('Invalid Midtrans signature_key.', 403);
  }

  const db = requireDb();
  const orderKey = sanitizeRtdbKey(payload.order_id);
  const idxSnap = await db.ref(`${INVOICE_ORDER_ID_INDEX_PATH}/${orderKey}`).get();
  const invoiceId = idxSnap.val() as string | null;

  if (!invoiceId) {
    logger.warn({ orderId: payload.order_id }, 'Midtrans webhook order_id not found');
    throw new SubscriptionServiceError('Invoice untuk order_id tersebut tidak ditemukan.', 404);
  }

  const existingInvoice = await fetchInvoiceRaw(invoiceId);
  if (!existingInvoice) {
    throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
  }

  const incomingAmount = Math.round(Number(payload.gross_amount));
  if (!Number.isFinite(incomingAmount) || incomingAmount !== Math.round(existingInvoice.total_amount)) {
    logger.warn(
      {
        orderId: payload.order_id,
        expected: existingInvoice.total_amount,
        actual: payload.gross_amount,
      },
      'Rejected Midtrans webhook: gross_amount mismatch'
    );
    throw new SubscriptionServiceError('Nominal pembayaran (gross_amount) tidak sesuai invoice.', 400);
  }

  // Catat audit log webhook (best-effort)
  const eventId = sanitizeRtdbKey(
    `${payload.order_id}_${payload.transaction_status}_${Date.now()}`
  );
  void db
    .ref(`${PAYMENT_EVENTS_PATH}/${eventId}`)
    .set({
      invoice_id: invoiceId,
      order_id: payload.order_id,
      transaction_id: payload.transaction_id || null,
      transaction_status: payload.transaction_status,
      fraud_status: payload.fraud_status || null,
      payment_type: payload.payment_type || null,
      gross_amount: payload.gross_amount,
      status_code: payload.status_code,
      received_at: new Date().toISOString(),
    })
    .catch(() => {});

  // Abaikan notifikasi non-paid (misal cancel/expire) dari order_id lama setelah user mengganti metode pembayaran
  const activeOrderId = existingInvoice.midtrans?.order_id;
  const incomingMapped = mapMidtransStatusToInvoiceStatus(
    payload.transaction_status,
    payload.fraud_status
  );
  if (activeOrderId && activeOrderId !== payload.order_id && incomingMapped !== 'paid') {
    logger.info(
      {
        invoiceId,
        incomingOrderId: payload.order_id,
        activeOrderId,
        transactionStatus: payload.transaction_status,
      },
      'Ignoring non-paid Midtrans webhook from superseded order_id'
    );
    const sub = await fetchSubscriptionRaw(existingInvoice.subscription_id);
    return { invoice: existingInvoice, subscription: sub, activated: false };
  }

  return await applyMidtransNotification(invoiceId, payload, 'webhook');
}

export async function syncInvoiceWithMidtrans(
  id: string,
  actor: SubscriptionActor
): Promise<{
  invoice: InvoiceRecord;
  subscription: SubscriptionRecord | null;
  activated: boolean;
  midtrans_found: boolean;
}> {
  const inv = await fetchInvoiceRaw(id);
  if (!inv) {
    throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
  }
  if (!actor.isAdmin && inv.user_id !== actor.id) {
    throw new SubscriptionServiceError('Anda tidak memiliki izin menyinkronkan invoice ini.', 403);
  }
  if (inv.status === 'paid') {
    const sub = await fetchSubscriptionRaw(inv.subscription_id);
    return { invoice: inv, subscription: sub, activated: false, midtrans_found: true };
  }

  // Cooldown 10 detik per invoice via Redis untuk mencegah spam ke Midtrans Core API
  const cooldownKey = `${INVOICE_SYNC_COOLDOWN_PREFIX}${id}`;
  try {
    const setRes = await redisConnection.set(cooldownKey, '1', 'EX', 10, 'NX');
    if (setRes !== 'OK') {
      throw new SubscriptionServiceError(
        'Mohon tunggu 10 detik sebelum memeriksa status pembayaran kembali.',
        429
      );
    }
  } catch (error) {
    if (error instanceof SubscriptionServiceError) throw error;
    // Abaikan jika Redis tidak terjangkau
  }

  const activeOrderId = inv.midtrans?.order_id || inv.invoice_number;
  const statusResult = await getMidtransTransactionStatus(activeOrderId);
  if (!statusResult.found || !statusResult.payload) {
    const sub = await fetchSubscriptionRaw(inv.subscription_id);
    return {
      invoice: inv,
      subscription: sub,
      activated: false,
      midtrans_found: false,
    };
  }

  const applied = await applyMidtransNotification(inv.id, statusResult.payload, 'sync');
  return {
    ...applied,
    midtrans_found: true,
  };
}

export async function changeInvoicePaymentMethod(
  id: string,
  channel: PaymentChannel,
  actor: SubscriptionActor
): Promise<{
  invoice: InvoiceRecord;
  payment: PaymentPayload;
}> {
  return await withInvoiceLock(id, async () => {
    const db = requireDb();
    const inv = await fetchInvoiceRaw(id);
    if (!inv) {
      throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
    }
    if (!actor.isSuperAdmin && inv.user_id !== actor.id) {
      throw new SubscriptionServiceError('Anda tidak memiliki izin mengubah metode pembayaran invoice ini.', 403);
    }
    if (inv.status === 'paid') {
      throw new SubscriptionServiceError('Invoice sudah lunas, metode pembayaran tidak dapat diubah.', 400);
    }
    if (!isInvoiceStillPayable(inv)) {
      throw new SubscriptionServiceError(
        'Invoice sudah kadaluarsa atau dibatalkan. Silakan terbitkan invoice baru di halaman detail langganan.',
        400
      );
    }
    if (inv.total_amount <= 0) {
      throw new SubscriptionServiceError('Invoice gratis tidak memerlukan metode pembayaran.', 400);
    }

    const subscription = await fetchSubscriptionRaw(inv.subscription_id);
    const oldOrderId = inv.midtrans?.order_id;
    if (oldOrderId) {
      await cancelMidtransTransaction(oldOrderId);
    }

    const attemptSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const newOrderId = `${inv.invoice_number}-${attemptSuffix}`;
    const remainingMs = Math.max(15 * 60 * 1000, Date.parse(inv.due_at) - Date.now());
    const remainingMinutes = Math.max(15, Math.floor(remainingMs / 60000));
    const remainingHours = Math.max(1, Math.ceil(remainingMinutes / 60));
    const pub = getMidtransPublicConfig();
    const nowIso = new Date().toISOString();

    let nextMidtrans: MidtransPaymentInfo;
    let nextStatus: InvoiceStatus = 'pending';
    let payment: PaymentPayload;

    const invoiceDiscount =
      inv.discount_amount > 0 && inv.voucher_code
        ? { code: inv.voucher_code, amount: inv.discount_amount }
        : null;

    if (channel === 'snap') {
      const snap = await createSnapTransaction({
        orderId: newOrderId,
        grossAmount: inv.total_amount,
        item: {
          id: inv.tarif_id,
          name: `${inv.tarif_snapshot.name} (${inv.tarif_snapshot.billed === 'yearly' ? 'Tahunan' : 'Bulanan'})`,
          price: inv.unit_price,
          quantity: inv.qty,
        },
        discount: invoiceDiscount,
        customer: {
          name: actor.name || actor.username,
          email: actor.email,
          phone: subscription?.notify_phone ?? null,
        },
        expiryHours: remainingHours,
        finishUrl: `${config.subscription.appBaseUrl}/invoices/${inv.id}`,
      });

      nextStatus = 'unpaid';
      nextMidtrans = {
        order_id: newOrderId,
        payment_channel: 'snap',
        snap_token: snap.token,
        snap_redirect_url: snap.redirect_url,
        transaction_id: null,
        payment_type: null,
        transaction_status: 'unpaid',
        fraud_status: null,
        settlement_time: null,
        last_webhook_at: null,
        va_bank: null,
        va_number: null,
        biller_code: null,
        qr_string: null,
        qr_url: null,
        expiry_time: null,
      };
      payment = {
        provider: 'midtrans',
        client_key: pub.client_key,
        snap_js_url: pub.snap_js_url,
        snap_token: snap.token,
        redirect_url: snap.redirect_url,
      };
    } else {
      const chargeRes = await chargeMidtransCoreTransaction({
        channel,
        orderId: newOrderId,
        grossAmount: inv.total_amount,
        item: {
          id: inv.tarif_id,
          name: `${inv.tarif_snapshot.name} (${inv.tarif_snapshot.billed === 'yearly' ? 'Tahunan' : 'Bulanan'})`,
          price: inv.unit_price,
          quantity: inv.qty,
        },
        discount: invoiceDiscount,
        customer: {
          name: actor.name || actor.username,
          email: actor.email,
          phone: subscription?.notify_phone ?? null,
        },
        expiryMinutes: remainingMinutes,
      });

      const extracted = extractMidtransPaymentDetails(chargeRes);
      nextStatus = 'pending';
      nextMidtrans = {
        order_id: chargeRes.order_id || newOrderId,
        payment_channel: channel,
        snap_token: null,
        snap_redirect_url: null,
        transaction_id: chargeRes.transaction_id || null,
        payment_type: chargeRes.payment_type || channel,
        transaction_status: chargeRes.transaction_status || 'pending',
        fraud_status: chargeRes.fraud_status || null,
        settlement_time: chargeRes.settlement_time || null,
        last_webhook_at: nowIso,
        va_bank: extracted.va_bank,
        va_number: extracted.va_number,
        biller_code: extracted.biller_code,
        qr_string: extracted.qr_string,
        qr_url: extracted.qr_url,
        expiry_time: extracted.expiry_time,
      };
      payment = {
        provider: 'midtrans',
        client_key: pub.client_key,
        snap_js_url: pub.snap_js_url,
        snap_token: null,
        redirect_url: null,
      };
    }

    const updatedInvoice: InvoiceRecord = {
      ...inv,
      status: nextStatus,
      midtrans: nextMidtrans,
      updated_at: nowIso,
    };

    await db.ref().update({
      [`${INVOICES_PATH}/${inv.id}`]: updatedInvoice,
      [`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(nextMidtrans.order_id)}`]: inv.id,
    });

    logger.info(
      {
        userId: actor.id,
        invoiceId: inv.id,
        channel,
        newOrderId: nextMidtrans.order_id,
        vaBank: nextMidtrans.va_bank,
        hasQr: Boolean(nextMidtrans.qr_string || nextMidtrans.qr_url),
      },
      'Invoice payment method changed'
    );

    return { invoice: updatedInvoice, payment };
  });
}

export async function runSubscriptionMaintenance(): Promise<MaintenanceResult> {
  const db = getFirebaseDatabase();
  if (!db) {
    return { expiredInvoices: 0, expiredSubscriptions: 0, remindersSent: 0 };
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let expiredInvoices = 0;
  let expiredSubscriptions = 0;
  let remindersSent = 0;

  // 1. Auto-expire invoices yang lewat due_at
  const invSnap = await db.ref(INVOICES_PATH).get();
  const invUpdates: Record<string, unknown> = {};
  const expiredInvoiceIds: string[] = [];
  invSnap.forEach((child) => {
    const val = child.val() as Partial<InvoiceRecord> | null;
    if (!val || !child.key) return;
    const inv = normalizeInvoiceRecord(child.key, val);
    if (inv.status === 'unpaid' || inv.status === 'pending') {
      const dueMs = Date.parse(inv.due_at);
      if (!Number.isNaN(dueMs) && dueMs <= now) {
        invUpdates[`${INVOICES_PATH}/${inv.id}/status`] = 'expired';
        invUpdates[`${INVOICES_PATH}/${inv.id}/updated_at`] = nowIso;
        expiredInvoiceIds.push(inv.id);
        expiredInvoices += 1;
      }
    }
  });
  if (Object.keys(invUpdates).length > 0) {
    await db.ref().update(invUpdates);
    for (const invId of expiredInvoiceIds) {
      await releaseVoucherUsageByInvoice(invId, 'expired');
    }
  }

  // 2. Auto-expire subscriptions & kirim pengingat H-7 / H-3 / H-1
  const subSnap = await db.ref(SUBSCRIPTIONS_PATH).get();
  const subUpdates: Record<string, unknown> = {};
  const reminderJobs: Array<{ phone: string; text: string }> = [];

  subSnap.forEach((child) => {
    const val = child.val() as Partial<SubscriptionRecord> | null;
    if (!val || !child.key) return;
    const sub = normalizeSubscriptionRecord(child.key, val);
    if ((sub.status !== 'active' && sub.status !== 'trial') || !sub.end_periode) return;

    const endMs = Date.parse(sub.end_periode);
    if (Number.isNaN(endMs)) return;

    if (endMs <= now) {
      subUpdates[`${SUBSCRIPTIONS_PATH}/${sub.id}/status`] = 'expired';
      subUpdates[`${SUBSCRIPTIONS_PATH}/${sub.id}/updated_at`] = nowIso;
      expiredSubscriptions += 1;
      return;
    }

    if (!sub.notify_phone) return;
    const daysLeft = Math.ceil((endMs - now) / (24 * 60 * 60 * 1000));
    const state =
      sub.reminder_state.period_end === sub.end_periode
        ? { ...sub.reminder_state }
        : defaultReminderState(sub.end_periode);

    let triggerKey: 'h7' | 'h3' | 'h1' | null = null;
    if (daysLeft <= 1 && !state.h1) {
      triggerKey = 'h1';
    } else if (daysLeft <= 3 && daysLeft > 1 && !state.h3) {
      triggerKey = 'h3';
    } else if (daysLeft <= 7 && daysLeft > 3 && !state.h7) {
      triggerKey = 'h7';
    }

    if (triggerKey) {
      state[triggerKey] = true;
      subUpdates[`${SUBSCRIPTIONS_PATH}/${sub.id}/reminder_state`] = state;
      reminderJobs.push({
        phone: sub.notify_phone,
        text: `Pengingat Langganan ⏰\n\nLangganan *${sub.nama_langganan}* (${sub.tarif_snapshot.name}) akan berakhir dalam *${daysLeft} hari* (${formatDateId(sub.end_periode)}).\n\nSegera lakukan perpanjangan di menu *Langganan Saya* agar layanan tetap berjalan tanpa gangguan.`,
      });
    }
  });

  if (Object.keys(subUpdates).length > 0) {
    await db.ref().update(subUpdates);
  }

  for (const job of reminderJobs) {
    const sent = await sendSubscriptionWhatsAppNotice(job.phone, job.text);
    if (sent) remindersSent += 1;
  }

  logger.info(
    { expiredInvoices, expiredSubscriptions, remindersSent },
    'Subscription maintenance completed'
  );
  return { expiredInvoices, expiredSubscriptions, remindersSent };
}

// ============================================================================
// SUPER ADMIN SUBSCRIPTION MANAGEMENT
// ============================================================================

function buildOwnerSummaryFromUser(
  userId: string,
  userMap: Map<string, PublicUserRecord>
): SubscriptionOwnerSummary {
  const found = userMap.get(userId);
  if (found) {
    return {
      id: found.id,
      name: found.name,
      email: found.email,
      username: found.username,
      role: found.role,
      status: found.status,
    };
  }
  if (userId === 'super_admin' || userId === 'bootstrap_admin') {
    return {
      id: userId,
      name: 'Super Admin',
      email: null,
      username: userId,
      role: 'super_admin',
      status: 'active',
    };
  }
  return {
    id: userId,
    name: userId,
    email: null,
    username: null,
    role: 'unknown',
    status: 'unknown',
  };
}

function parseOptionalIsoDate(value: string | null | undefined, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new SubscriptionServiceError(`Format tanggal ${label} tidak valid.`, 400);
  }
  return new Date(ms).toISOString();
}

export async function listAllSubscriptionsForAdmin(filters?: {
  userId?: string;
  tarifId?: string;
  status?: SubscriptionStatus;
  search?: string;
}): Promise<{
  items: AdminSubscriptionListItem[];
  summary: AdminSubscriptionSummary;
}> {
  const db = requireDb();

  const [subSnap, allUsers] = await Promise.all([
    db.ref(SUBSCRIPTIONS_PATH).get(),
    listUsers().catch(() => [] as PublicUserRecord[]),
  ]);

  const userMap = new Map<string, PublicUserRecord>();
  for (const u of allUsers) {
    userMap.set(u.id, u);
  }

  const allSubs: SubscriptionRecord[] = [];
  subSnap.forEach((child) => {
    const val = child.val() as Partial<SubscriptionRecord> | null;
    if (!val || !child.key) return;
    allSubs.push(normalizeSubscriptionRecord(child.key, val));
  });

  // Hitung KPI summary dari seluruh langganan (sebelum filter tampilan)
  const uniqueUserIds = new Set<string>();
  const summary: AdminSubscriptionSummary = {
    total: allSubs.length,
    active: 0,
    trial: 0,
    pending_payment: 0,
    expired: 0,
    suspended: 0,
    cancelled: 0,
    unique_users: 0,
  };
  for (const sub of allSubs) {
    uniqueUserIds.add(sub.user_id);
    if (sub.status === 'active') summary.active += 1;
    else if (sub.status === 'trial') summary.trial += 1;
    else if (sub.status === 'pending_payment') summary.pending_payment += 1;
    else if (sub.status === 'expired') summary.expired += 1;
    else if (sub.status === 'suspended') summary.suspended += 1;
    else if (sub.status === 'cancelled') summary.cancelled += 1;
  }
  summary.unique_users = uniqueUserIds.size;

  const searchLower = filters?.search?.trim().toLowerCase();
  const filtered = allSubs.filter((sub) => {
    if (filters?.userId && sub.user_id !== filters.userId) return false;
    if (filters?.tarifId && sub.tarif_id !== filters.tarifId) return false;
    if (filters?.status && sub.status !== filters.status) return false;
    if (searchLower) {
      const owner = buildOwnerSummaryFromUser(sub.user_id, userMap);
      const hay = [
        sub.nama_langganan,
        sub.tarif_snapshot.name,
        sub.id,
        sub.user_id,
        owner.name,
        owner.email || '',
        owner.username || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  const items = await Promise.all(
    filtered.map(async (sub): Promise<AdminSubscriptionListItem> => {
      const [lastInvoice, invIdxSnap] = await Promise.all([
        sub.last_invoice_id ? fetchInvoiceRaw(sub.last_invoice_id) : Promise.resolve(null),
        db.ref(`${SUBSCRIPTION_INVOICES_PATH}/${sub.id}`).get(),
      ]);
      const invCount = invIdxSnap.exists()
        ? Object.keys(invIdxSnap.val() as Record<string, boolean>).length
        : 0;
      return {
        ...sub,
        last_invoice: lastInvoice,
        invoice_count: invCount,
        owner: buildOwnerSummaryFromUser(sub.user_id, userMap),
      };
    })
  );

  return { items, summary };
}

export async function getAdminSubscriptionDetail(id: string): Promise<AdminSubscriptionDetail> {
  const sub = await fetchSubscriptionRaw(id);
  if (!sub) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  const [invoices, allUsers] = await Promise.all([
    fetchInvoicesForSubscription(sub.id),
    listUsers().catch(() => [] as PublicUserRecord[]),
  ]);

  const userMap = new Map<string, PublicUserRecord>();
  for (const u of allUsers) {
    userMap.set(u.id, u);
  }

  return {
    ...sub,
    invoices,
    owner: buildOwnerSummaryFromUser(sub.user_id, userMap),
  };
}

export async function adminCreateSubscription(
  input: AdminCreateSubscriptionInput,
  actor: SubscriptionActor
): Promise<CreateSubscriptionResult> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat mengelola langganan user.', 403);
  }

  const db = requireDb();
  const targetUser = await getUserById(input.user_id);
  const tarif = await getTarifById(input.tarif_id, { includeInactive: true });

  if (input.mode === 'invoice_midtrans') {
    assertTarifEligibleForCheckout(tarif);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const dueIso = new Date(
    now.getTime() + config.subscription.invoiceExpiryHours * 60 * 60 * 1000
  ).toISOString();

  const qty = input.mode === 'trial' ? 1 : Math.max(1, Math.floor(input.qty));
  const notifyPhone = normalizeNotifyPhone(input.notify_phone);
  const subId = generateSubscriptionId();
  const invId = generateInvoiceId();
  const invoiceNumber = generateInvoiceNumber(now);
  const snapshot = buildTarifSnapshot(tarif);
  const midtransPub = getMidtransPublicConfig();

  const customStartIso = parseOptionalIsoDate(input.start_periode, 'mulai periode');
  const customEndIso = parseOptionalIsoDate(input.end_periode, 'akhir periode');
  if (customStartIso && customEndIso && Date.parse(customEndIso) <= Date.parse(customStartIso)) {
    throw new SubscriptionServiceError('Tanggal akhir periode harus lebih besar dari tanggal mulai.', 400);
  }

  const isFreeManual = input.mode === 'activate_manual' && Boolean(input.mark_as_free);
  const unitPrice = input.mode === 'trial' || isFreeManual ? 0 : Math.round(tarif.price);
  const subtotal = unitPrice * qty;
  const totalAmount = subtotal;

  let invoiceStatus: InvoiceStatus = 'paid';
  let invoiceType: InvoiceType = input.mode === 'trial' ? 'trial' : 'initial';
  let subStatus: SubscriptionStatus = 'active';
  let startPeriode: string | null = customStartIso || nowIso;
  let endPeriode: string | null = customEndIso;
  let activatedAt: string | null = nowIso;
  let paidAt: string | null = nowIso;
  let midtransInfo: MidtransPaymentInfo | null = null;
  let payment: PaymentPayload = {
    provider: 'free',
    client_key: null,
    snap_js_url: midtransPub.snap_js_url,
    snap_token: null,
    redirect_url: null,
  };

  if (input.mode === 'trial') {
    const trialDays = tarif.trial_days > 0 ? tarif.trial_days : 7;
    const baseDate = new Date(Date.parse(startPeriode));
    endPeriode = customEndIso || new Date(baseDate.getTime() + trialDays * 24 * 60 * 60 * 1000).toISOString();
    subStatus = 'trial';
    invoiceStatus = 'paid';
  } else if (input.mode === 'activate_manual') {
    const baseDate = new Date(Date.parse(startPeriode));
    endPeriode = customEndIso || addBillingPeriod(baseDate, tarif.billed, qty).toISOString();
    subStatus = 'active';
    invoiceStatus = 'paid';
  } else {
    // invoice_midtrans
    if (totalAmount === 0) {
      const baseDate = new Date(Date.parse(startPeriode));
      endPeriode = customEndIso || addBillingPeriod(baseDate, tarif.billed, qty).toISOString();
      subStatus = 'active';
      invoiceStatus = 'paid';
    } else {
      const snap = await createSnapTransaction({
        orderId: invoiceNumber,
        grossAmount: totalAmount,
        item: {
          id: tarif.id,
          name: `${tarif.name} (${tarif.billed === 'yearly' ? 'Tahunan' : 'Bulanan'})`,
          price: unitPrice,
          quantity: qty,
        },
        customer: {
          name: targetUser.name || targetUser.username || targetUser.email,
          email: targetUser.email,
          phone: notifyPhone,
        },
        expiryHours: config.subscription.invoiceExpiryHours,
        finishUrl: `${config.subscription.appBaseUrl}/subscriptions/${subId}?invoice=${invId}`,
      });

      invoiceStatus = 'unpaid';
      subStatus = 'pending_payment';
      startPeriode = null;
      endPeriode = null;
      activatedAt = null;
      paidAt = null;

      midtransInfo = {
        order_id: invoiceNumber,
        snap_token: snap.token,
        snap_redirect_url: snap.redirect_url,
        transaction_id: null,
        payment_type: null,
        transaction_status: 'unpaid',
        fraud_status: null,
        settlement_time: null,
        last_webhook_at: null,
      };
      payment = {
        provider: 'midtrans',
        client_key: midtransPub.client_key,
        snap_js_url: midtransPub.snap_js_url,
        snap_token: snap.token,
        redirect_url: snap.redirect_url,
      };
    }
  }

  const subscription: SubscriptionRecord = {
    id: subId,
    user_id: targetUser.id,
    nama_langganan: input.nama_langganan.trim(),
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    status: subStatus,
    start_periode: startPeriode,
    end_periode: endPeriode,
    last_invoice_id: invId,
    notify_phone: notifyPhone,
    reminder_state: defaultReminderState(endPeriode),
    activated_at: activatedAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const invoice: InvoiceRecord = {
    id: invId,
    invoice_number: invoiceNumber,
    subscription_id: subId,
    user_id: targetUser.id,
    type: invoiceType,
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    qty,
    unit_price: unitPrice,
    subtotal,
    discount_amount: 0,
    voucher_code: null,
    voucher_snapshot: null,
    tax_amount: 0,
    total_amount: totalAmount,
    currency: tarif.unit || 'IDR',
    status: invoiceStatus,
    applied_start_periode: startPeriode,
    applied_end_periode: endPeriode,
    midtrans: midtransInfo,
    issued_at: nowIso,
    due_at: dueIso,
    paid_at: paidAt,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const updates: Record<string, unknown> = {
    [`${SUBSCRIPTIONS_PATH}/${subId}`]: subscription,
    [`${USER_SUBSCRIPTIONS_PATH}/${targetUser.id}/${subId}`]: true,
    [`${TARIF_SUBSCRIPTIONS_PATH}/${tarif.id}/${subId}`]: true,
    [`${INVOICES_PATH}/${invId}`]: invoice,
    [`${SUBSCRIPTION_INVOICES_PATH}/${subId}/${invId}`]: true,
    [`${USER_INVOICES_PATH}/${targetUser.id}/${invId}`]: true,
    [`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(invoiceNumber)}`]: invId,
  };

  await db.ref().update(updates);

  logger.info(
    {
      adminId: actor.id,
      targetUserId: targetUser.id,
      subscriptionId: subId,
      invoiceId: invId,
      mode: input.mode,
      status: subStatus,
    },
    'Super Admin created subscription for user'
  );

  if (notifyPhone && (subStatus === 'active' || subStatus === 'trial')) {
    void sendSubscriptionWhatsAppNotice(
      notifyPhone,
      `Halo ${targetUser.name},\n\nAdmin telah mengaktifkan langganan *${subscription.nama_langganan}* (${tarif.name}).\nStatus: *${subStatus === 'trial' ? 'FREE TRIAL' : 'AKTIF'}*\nMasa berlaku: ${formatDateId(startPeriode)} s/d ${formatDateId(endPeriode)}.`
    );
  }

  return { subscription, invoice, payment };
}

export async function adminUpdateSubscription(
  id: string,
  input: AdminUpdateSubscriptionInput,
  actor: SubscriptionActor
): Promise<SubscriptionRecord> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat mengubah langganan user.', 403);
  }

  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  let nextTarifId = existing.tarif_id;
  let nextSnapshot = existing.tarif_snapshot;
  const updates: Record<string, unknown> = {};

  if (input.tarif_id && input.tarif_id !== existing.tarif_id) {
    const newTarif = await getTarifById(input.tarif_id, { includeInactive: true });
    nextTarifId = newTarif.id;
    nextSnapshot = buildTarifSnapshot(newTarif);
    updates[`${TARIF_SUBSCRIPTIONS_PATH}/${existing.tarif_id}/${existing.id}`] = null;
    updates[`${TARIF_SUBSCRIPTIONS_PATH}/${newTarif.id}/${existing.id}`] = true;
  }

  const nextStart =
    input.start_periode !== undefined
      ? parseOptionalIsoDate(input.start_periode, 'mulai periode')
      : existing.start_periode;
  const nextEnd =
    input.end_periode !== undefined
      ? parseOptionalIsoDate(input.end_periode, 'akhir periode')
      : existing.end_periode;

  if (nextStart && nextEnd && Date.parse(nextEnd) <= Date.parse(nextStart)) {
    throw new SubscriptionServiceError('Tanggal akhir periode harus lebih besar dari tanggal mulai.', 400);
  }

  const nextStatus = input.status ?? existing.status;
  const nowIso = new Date().toISOString();
  const endChanged = nextEnd !== existing.end_periode;

  const updated: SubscriptionRecord = {
    ...existing,
    nama_langganan:
      input.nama_langganan !== undefined ? input.nama_langganan.trim() : existing.nama_langganan,
    notify_phone:
      input.notify_phone !== undefined
        ? normalizeNotifyPhone(input.notify_phone)
        : existing.notify_phone,
    tarif_id: nextTarifId,
    tarif_snapshot: nextSnapshot,
    status: nextStatus,
    start_periode: nextStart,
    end_periode: nextEnd,
    reminder_state: endChanged ? defaultReminderState(nextEnd) : existing.reminder_state,
    activated_at:
      existing.activated_at || (nextStatus === 'active' || nextStatus === 'trial' ? nowIso : null),
    updated_at: nowIso,
  };

  updates[`${SUBSCRIPTIONS_PATH}/${existing.id}`] = updated;
  await db.ref().update(updates);

  logger.info(
    { adminId: actor.id, subscriptionId: existing.id, userId: existing.user_id, status: nextStatus },
    'Super Admin updated user subscription'
  );

  return updated;
}

export async function adminExtendSubscription(
  id: string,
  input: AdminExtendSubscriptionInput,
  actor: SubscriptionActor
): Promise<{ subscription: SubscriptionRecord; invoice: InvoiceRecord | null }> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat memperpanjang langganan user.', 403);
  }

  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  const targetTarifId = input.tarif_id || existing.tarif_id;
  const tarif = await getTarifById(targetTarifId, { includeInactive: true });
  const snapshot = buildTarifSnapshot(tarif);

  const now = new Date();
  const nowIso = now.toISOString();
  const existingEndMs = existing.end_periode ? Date.parse(existing.end_periode) : 0;
  const isStillActive =
    (existing.status === 'active' || existing.status === 'trial') &&
    !Number.isNaN(existingEndMs) &&
    existingEndMs > now.getTime();

  const baseDate = isStillActive ? new Date(existingEndMs) : now;
  let newEndDate: Date;
  let effectiveQty = 1;

  if (input.days && input.days > 0) {
    newEndDate = new Date(baseDate.getTime() + Math.floor(input.days) * 24 * 60 * 60 * 1000);
    effectiveQty = 1;
  } else {
    effectiveQty = Math.max(1, Math.floor(input.qty || 1));
    newEndDate = addBillingPeriod(baseDate, tarif.billed, effectiveQty);
  }

  const appliedStart = baseDate.toISOString();
  const appliedEnd = newEndDate.toISOString();
  const nextStart = isStillActive && existing.start_periode ? existing.start_periode : nowIso;

  let createdInvoice: InvoiceRecord | null = null;
  const updates: Record<string, unknown> = {};

  if (input.create_invoice !== false) {
    const invId = generateInvoiceId();
    const invoiceNumber = generateInvoiceNumber(now);
    const unitPrice = input.mark_as_free ? 0 : Math.round(tarif.price);
    const subtotal = input.days && input.days > 0 && input.mark_as_free ? 0 : unitPrice * effectiveQty;

    createdInvoice = {
      id: invId,
      invoice_number: invoiceNumber,
      subscription_id: existing.id,
      user_id: existing.user_id,
      type: existing.activated_at ? 'renewal' : 'initial',
      tarif_id: tarif.id,
      tarif_snapshot: snapshot,
      qty: effectiveQty,
      unit_price: unitPrice,
      subtotal,
      discount_amount: 0,
      voucher_code: null,
      voucher_snapshot: null,
      tax_amount: 0,
      total_amount: subtotal,
      currency: tarif.unit || 'IDR',
      status: 'paid',
      applied_start_periode: appliedStart,
      applied_end_periode: appliedEnd,
      midtrans: null,
      issued_at: nowIso,
      due_at: nowIso,
      paid_at: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    };

    updates[`${INVOICES_PATH}/${invId}`] = createdInvoice;
    updates[`${SUBSCRIPTION_INVOICES_PATH}/${existing.id}/${invId}`] = true;
    updates[`${USER_INVOICES_PATH}/${existing.user_id}/${invId}`] = true;
    updates[`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(invoiceNumber)}`] = invId;
  }

  if (tarif.id !== existing.tarif_id) {
    updates[`${TARIF_SUBSCRIPTIONS_PATH}/${existing.tarif_id}/${existing.id}`] = null;
    updates[`${TARIF_SUBSCRIPTIONS_PATH}/${tarif.id}/${existing.id}`] = true;
  }

  const updatedSub: SubscriptionRecord = {
    ...existing,
    tarif_id: tarif.id,
    tarif_snapshot: snapshot,
    status: 'active',
    start_periode: nextStart,
    end_periode: appliedEnd,
    last_invoice_id: createdInvoice ? createdInvoice.id : existing.last_invoice_id,
    reminder_state: defaultReminderState(appliedEnd),
    activated_at: existing.activated_at || nowIso,
    updated_at: nowIso,
  };

  updates[`${SUBSCRIPTIONS_PATH}/${existing.id}`] = updatedSub;
  await db.ref().update(updates);

  logger.info(
    {
      adminId: actor.id,
      subscriptionId: existing.id,
      userId: existing.user_id,
      appliedEnd,
      invoiceId: createdInvoice?.id ?? null,
    },
    'Super Admin extended user subscription'
  );

  if (updatedSub.notify_phone) {
    void sendSubscriptionWhatsAppNotice(
      updatedSub.notify_phone,
      `Perpanjangan Langganan ✅\n\nAdmin telah memperpanjang langganan *${updatedSub.nama_langganan}* (${tarif.name}).\nMasa berlaku baru s/d: *${formatDateId(appliedEnd)}*.`
    );
  }

  return { subscription: updatedSub, invoice: createdInvoice };
}

export async function adminChangeSubscriptionStatus(
  id: string,
  status: SubscriptionStatus,
  options: { mark_pending_invoice_paid?: boolean },
  actor: SubscriptionActor
): Promise<SubscriptionRecord> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat mengubah status langganan.', 403);
  }

  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  if (status === 'active' && options.mark_pending_invoice_paid && existing.last_invoice_id) {
    const lastInv = await fetchInvoiceRaw(existing.last_invoice_id);
    if (lastInv && (lastInv.status === 'unpaid' || lastInv.status === 'pending')) {
      const res = await adminMarkInvoicePaid(lastInv.id, actor);
      if (res.subscription) return res.subscription;
    }
  }

  const nowIso = new Date().toISOString();
  const updates: Record<string, unknown> = {
    [`${SUBSCRIPTIONS_PATH}/${existing.id}/status`]: status,
    [`${SUBSCRIPTIONS_PATH}/${existing.id}/updated_at`]: nowIso,
  };

  let nextActivatedAt = existing.activated_at;
  if ((status === 'active' || status === 'trial') && !existing.activated_at) {
    updates[`${SUBSCRIPTIONS_PATH}/${existing.id}/activated_at`] = nowIso;
    nextActivatedAt = nowIso;
  }

  const cancelledInvIds: string[] = [];
  if (status === 'cancelled') {
    const invoices = await fetchInvoicesForSubscription(existing.id);
    for (const inv of invoices) {
      if (inv.status === 'unpaid' || inv.status === 'pending') {
        updates[`${INVOICES_PATH}/${inv.id}/status`] = 'cancelled';
        updates[`${INVOICES_PATH}/${inv.id}/updated_at`] = nowIso;
        cancelledInvIds.push(inv.id);
        if (inv.midtrans?.order_id) {
          void cancelMidtransTransaction(inv.midtrans.order_id);
        }
      }
    }
  }

  await db.ref().update(updates);
  for (const invId of cancelledInvIds) {
    await releaseVoucherUsageByInvoice(invId, 'cancelled');
  }

  logger.info(
    { adminId: actor.id, subscriptionId: existing.id, from: existing.status, to: status },
    'Super Admin changed subscription status'
  );

  return {
    ...existing,
    status,
    activated_at: nextActivatedAt,
    updated_at: nowIso,
  };
}

export async function adminMarkInvoicePaid(
  invoiceId: string,
  actor: SubscriptionActor
): Promise<{ invoice: InvoiceRecord; subscription: SubscriptionRecord | null }> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat menandai invoice lunas secara manual.', 403);
  }

  return await withInvoiceLock(invoiceId, async () => {
    const db = requireDb();
    const invoice = await fetchInvoiceRaw(invoiceId);
    if (!invoice) {
      throw new SubscriptionServiceError('Invoice tidak ditemukan.', 404);
    }
    if (invoice.status === 'paid') {
      const sub = await fetchSubscriptionRaw(invoice.subscription_id);
      return { invoice, subscription: sub };
    }
    if (invoice.status === 'cancelled' || invoice.status === 'refunded') {
      throw new SubscriptionServiceError(
        `Invoice berstatus "${invoice.status}" tidak dapat ditandai lunas.`,
        400
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const subscription = await fetchSubscriptionRaw(invoice.subscription_id);

    let updatedSub: SubscriptionRecord | null = null;
    let appliedStart = nowIso;
    let appliedEnd = addBillingPeriod(now, invoice.tarif_snapshot.billed, invoice.qty).toISOString();

    const updates: Record<string, unknown> = {};

    if (subscription) {
      const existingEndMs = subscription.end_periode ? Date.parse(subscription.end_periode) : 0;
      const isStillActive =
        (subscription.status === 'active' || subscription.status === 'trial') &&
        !Number.isNaN(existingEndMs) &&
        existingEndMs > now.getTime();

      const baseDate = isStillActive ? new Date(existingEndMs) : now;
      appliedStart = isStillActive ? new Date(existingEndMs).toISOString() : nowIso;
      appliedEnd = addBillingPeriod(baseDate, invoice.tarif_snapshot.billed, invoice.qty).toISOString();
      const nextStartPeriode =
        isStillActive && subscription.start_periode ? subscription.start_periode : nowIso;

      updatedSub = {
        ...subscription,
        tarif_id: invoice.tarif_id,
        tarif_snapshot: invoice.tarif_snapshot,
        status: 'active',
        start_periode: nextStartPeriode,
        end_periode: appliedEnd,
        last_invoice_id: invoice.id,
        reminder_state: defaultReminderState(appliedEnd),
        activated_at: subscription.activated_at || nowIso,
        updated_at: nowIso,
      };

      updates[`${SUBSCRIPTIONS_PATH}/${subscription.id}`] = updatedSub;
      updates[`${TARIF_SUBSCRIPTIONS_PATH}/${invoice.tarif_id}/${subscription.id}`] = true;
    }

    const paidInvoice: InvoiceRecord = {
      ...invoice,
      status: 'paid',
      applied_start_periode: appliedStart,
      applied_end_periode: appliedEnd,
      paid_at: nowIso,
      updated_at: nowIso,
    };

    updates[`${INVOICES_PATH}/${invoice.id}`] = paidInvoice;
    await db.ref().update(updates);
    await redeemVoucherUsageByInvoice(invoice.id);

    if (invoice.midtrans?.order_id) {
      void cancelMidtransTransaction(invoice.midtrans.order_id);
    }

    logger.info(
      { adminId: actor.id, invoiceId: invoice.id, subscriptionId: subscription?.id },
      'Super Admin manually marked invoice as paid'
    );

    if (updatedSub?.notify_phone) {
      const periodLabel =
        invoice.tarif_snapshot.billed === 'yearly'
          ? `${invoice.qty} tahun`
          : `${invoice.qty} bulan`;
      void sendSubscriptionWhatsAppNotice(
        updatedSub.notify_phone,
        `Pembayaran *DIKONFIRMASI ADMIN*! ✅\n\nLangganan: *${updatedSub.nama_langganan}*\nPaket: ${invoice.tarif_snapshot.name} (${periodLabel})\nNo. Invoice: ${invoice.invoice_number}\nStatus: *AKTIF*\nMasa Berlaku: ${formatDateId(updatedSub.start_periode)} s/d ${formatDateId(updatedSub.end_periode)}`
      );
    }

    return { invoice: paidInvoice, subscription: updatedSub };
  });
}

export async function adminDeleteSubscription(
  id: string,
  options: { force?: boolean },
  actor: SubscriptionActor
): Promise<{ deleted_id: string; deleted_invoices: number }> {
  if (!actor.isSuperAdmin) {
    throw new SubscriptionServiceError('Hanya Super Admin yang dapat menghapus langganan.', 403);
  }

  const db = requireDb();
  const existing = await fetchSubscriptionRaw(id);
  if (!existing) {
    throw new SubscriptionServiceError('Langganan tidak ditemukan.', 404);
  }

  if (
    !options.force &&
    (existing.status === 'active' || existing.status === 'trial' || existing.status === 'suspended')
  ) {
    throw new SubscriptionServiceError(
      `Langganan berstatus "${existing.status}" tidak dapat dihapus langsung. Ubah status atau gunakan konfirmasi hapus paksa.`,
      409
    );
  }

  const invoices = await fetchInvoicesForSubscription(existing.id);
  const updates: Record<string, unknown> = {
    [`${SUBSCRIPTIONS_PATH}/${existing.id}`]: null,
    [`${USER_SUBSCRIPTIONS_PATH}/${existing.user_id}/${existing.id}`]: null,
    [`${TARIF_SUBSCRIPTIONS_PATH}/${existing.tarif_id}/${existing.id}`]: null,
    [`${SUBSCRIPTION_INVOICES_PATH}/${existing.id}`]: null,
  };

  for (const inv of invoices) {
    if (inv.status === 'unpaid' || inv.status === 'pending') {
      await releaseVoucherUsageByInvoice(inv.id, 'cancelled');
      if (inv.midtrans?.order_id) {
        void cancelMidtransTransaction(inv.midtrans.order_id);
      }
    }
    updates[`${INVOICES_PATH}/${inv.id}`] = null;
    updates[`${USER_INVOICES_PATH}/${inv.user_id}/${inv.id}`] = null;
    if (inv.invoice_number) {
      updates[`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(inv.invoice_number)}`] = null;
    }
    if (inv.midtrans?.order_id && inv.midtrans.order_id !== inv.invoice_number) {
      updates[`${INVOICE_ORDER_ID_INDEX_PATH}/${sanitizeRtdbKey(inv.midtrans.order_id)}`] = null;
    }
  }

  await db.ref().update(updates);

  logger.info(
    { adminId: actor.id, subscriptionId: existing.id, userId: existing.user_id, deletedInvoices: invoices.length },
    'Super Admin deleted subscription'
  );

  return { deleted_id: existing.id, deleted_invoices: invoices.length };
}
