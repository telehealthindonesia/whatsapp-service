import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { getTarifById, type TarifAppRecord } from './tarifService.js';
import { redisConnection } from '../queues/redis.js';
import { logger } from '../utils/logger.js';

export const VOUCHER_DISCOUNT_TYPES = ['fixed', 'percentage'] as const;
export type VoucherDiscountType = (typeof VOUCHER_DISCOUNT_TYPES)[number];

export const VOUCHER_INVOICE_TYPES = ['initial', 'renewal'] as const;
export type VoucherInvoiceType = (typeof VOUCHER_INVOICE_TYPES)[number];

export const VOUCHER_USAGE_STATUSES = ['reserved', 'redeemed', 'released'] as const;
export type VoucherUsageStatus = (typeof VOUCHER_USAGE_STATUSES)[number];

export const VOUCHER_COMPUTED_STATUSES = [
  'active',
  'inactive',
  'scheduled',
  'expired',
  'exhausted',
] as const;
export type VoucherComputedStatus = (typeof VOUCHER_COMPUTED_STATUSES)[number];

export interface VoucherRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  discount_type: VoucherDiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  min_transaction_amount: number;
  applicable_tarif_ids: string[] | null;
  applicable_invoice_types: VoucherInvoiceType[];
  allowed_user_ids: string[] | null;
  max_total_uses: number | null;
  max_uses_per_user: number;
  reserved_count: number;
  redeemed_count: number;
  total_discount_given: number;
  valid_from: string;
  valid_until: string | null;
  is_public: boolean;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface VoucherWithMeta extends VoucherRecord {
  computed_status: VoucherComputedStatus;
  remaining_uses: number | null;
  has_usages: boolean;
}

export interface VoucherUsageRecord {
  id: string;
  voucher_id: string;
  voucher_code: string;
  user_id: string;
  subscription_id: string;
  invoice_id: string;
  invoice_number: string;
  invoice_type: VoucherInvoiceType;
  subtotal_amount: number;
  discount_amount: number;
  final_amount: number;
  status: VoucherUsageStatus;
  reserved_at: string;
  redeemed_at: string | null;
  released_at: string | null;
  release_reason: string | null;
}

export interface InvoiceVoucherSnapshot {
  usage_id: string;
  voucher_id: string;
  code: string;
  name: string;
  discount_type: VoucherDiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  discount_amount: number;
}

export interface VoucherActor {
  id: string;
  username: string;
}

export interface CreateVoucherInput {
  code?: string;
  auto_generate_code?: boolean;
  code_prefix?: string | null;
  name: string;
  description?: string | null;
  discount_type: VoucherDiscountType;
  discount_value: number;
  max_discount_amount?: number | null;
  min_transaction_amount?: number;
  applicable_tarif_ids?: string[] | null;
  applicable_invoice_types?: VoucherInvoiceType[];
  allowed_user_ids?: string[] | null;
  max_total_uses?: number | null;
  max_uses_per_user?: number;
  valid_from?: string;
  valid_until?: string | null;
  is_public?: boolean;
  is_active?: boolean;
}

export interface UpdateVoucherInput {
  code?: string;
  name?: string;
  description?: string | null;
  discount_type?: VoucherDiscountType;
  discount_value?: number;
  max_discount_amount?: number | null;
  min_transaction_amount?: number;
  applicable_tarif_ids?: string[] | null;
  applicable_invoice_types?: VoucherInvoiceType[];
  allowed_user_ids?: string[] | null;
  max_total_uses?: number | null;
  max_uses_per_user?: number;
  valid_from?: string;
  valid_until?: string | null;
  is_public?: boolean;
  is_active?: boolean;
}

export interface ListVoucherFilters {
  status?: VoucherComputedStatus;
  discount_type?: VoucherDiscountType;
  search?: string;
}

export interface VoucherValidationResult {
  voucher: VoucherRecord;
  pricing: {
    unit_price: number;
    qty: number;
    subtotal: number;
    discount_amount: number;
    total_amount: number;
    currency: string;
  };
}

export interface AvailableVoucherItem {
  id: string;
  code: string;
  name: string;
  description: string | null;
  discount_type: VoucherDiscountType;
  discount_value: number;
  max_discount_amount: number | null;
  min_transaction_amount: number;
  applicable_tarif_ids: string[] | null;
  applicable_invoice_types: VoucherInvoiceType[];
  valid_until: string | null;
  remaining_uses: number | null;
  eligible: boolean;
  estimated_discount: number | null;
  ineligible_reason: string | null;
}

export class VoucherServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'VoucherServiceError';
  }
}

const VOUCHERS_PATH = 'whatsapp/vouchers';
const VOUCHER_CODE_INDEX_PATH = 'whatsapp/voucherCodeIndex';
const VOUCHER_USAGES_PATH = 'whatsapp/voucherUsages';
const VOUCHER_USAGES_BY_VOUCHER_PATH = 'whatsapp/voucherUsagesByVoucher';
const VOUCHER_USAGES_BY_USER_PATH = 'whatsapp/voucherUsagesByUser';
const INVOICE_VOUCHER_USAGE_PATH = 'whatsapp/invoiceVoucherUsage';

const VOUCHER_LOCK_PREFIX = 'tsi:lock:voucher:';
const VOUCHER_VALIDATE_RATE_PREFIX = 'tsi:rate:voucher_validate:';
const VALIDATE_RATE_MAX = 20;
const VALIDATE_RATE_WINDOW_SEC = 60;

const inMemoryVoucherLocks = new Set<string>();
const inMemoryRateCounters = new Map<string, { count: number; resetAt: number }>();

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new VoucherServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Fitur manajemen voucher memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function generateVoucherId(): string {
  return `vch_${crypto.randomBytes(8).toString('hex')}`;
}

function generateVoucherUsageId(): string {
  return `vus_${crypto.randomBytes(8).toString('hex')}`;
}

function sanitizeRtdbKey(key: string): string {
  return key.replace(/[.#$\[\]\/]/g, '_');
}

export function generateVoucherCode(prefix?: string | null): string {
  const bytes = crypto.randomBytes(8);
  let randomPart = '';
  for (let i = 0; i < 8; i += 1) {
    randomPart += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  const cleanPrefix = (prefix || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 12);
  if (cleanPrefix) {
    return `${cleanPrefix}-${randomPart.slice(0, 6)}`.slice(0, 32);
  }
  return randomPart;
}

export function normalizeVoucherCode(raw: string): string {
  const code = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) {
    throw new VoucherServiceError(
      'Kode voucher harus 3–32 karakter dan hanya boleh berisi huruf, angka, tanda hubung (-), atau garis bawah (_).',
      400
    );
  }
  return code;
}

function formatRp(amount: number): string {
  return `Rp${Math.round(Number(amount || 0)).toLocaleString('id-ID')}`;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeStringArray(arr: string[] | null | undefined): string[] | null {
  if (!arr || !Array.isArray(arr)) return null;
  const cleaned = Array.from(
    new Set(arr.map((s) => String(s || '').trim()).filter((s) => s.length > 0))
  );
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeInvoiceTypes(arr?: unknown): VoucherInvoiceType[] {
  if (!Array.isArray(arr)) return ['initial', 'renewal'];
  const valid = Array.from(
    new Set(
      arr.filter((item): item is VoucherInvoiceType =>
        VOUCHER_INVOICE_TYPES.includes(item as VoucherInvoiceType)
      )
    )
  );
  return valid.length > 0 ? valid : ['initial', 'renewal'];
}

function normalizeIsoDate(raw: string, fieldLabel: string): string {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new VoucherServiceError(`Format tanggal ${fieldLabel} tidak valid.`, 400);
  }
  return new Date(ms).toISOString();
}

function normalizeStoredVoucher(id: string, val: Partial<VoucherRecord>): VoucherRecord {
  const discountType: VoucherDiscountType = VOUCHER_DISCOUNT_TYPES.includes(
    val.discount_type as VoucherDiscountType
  )
    ? (val.discount_type as VoucherDiscountType)
    : 'fixed';

  const discountValue =
    typeof val.discount_value === 'number' && Number.isFinite(val.discount_value) && val.discount_value >= 0
      ? discountType === 'fixed'
        ? Math.round(val.discount_value)
        : Math.round(val.discount_value * 100) / 100
      : 0;

  const maxDiscount =
    typeof val.max_discount_amount === 'number' &&
    Number.isFinite(val.max_discount_amount) &&
    val.max_discount_amount > 0
      ? Math.round(val.max_discount_amount)
      : null;

  const minTx =
    typeof val.min_transaction_amount === 'number' &&
    Number.isFinite(val.min_transaction_amount) &&
    val.min_transaction_amount >= 0
      ? Math.round(val.min_transaction_amount)
      : 0;

  const maxTotal =
    typeof val.max_total_uses === 'number' &&
    Number.isFinite(val.max_total_uses) &&
    val.max_total_uses >= 1
      ? Math.floor(val.max_total_uses)
      : null;

  const maxPerUser =
    typeof val.max_uses_per_user === 'number' &&
    Number.isFinite(val.max_uses_per_user) &&
    val.max_uses_per_user >= 1
      ? Math.floor(val.max_uses_per_user)
      : 1;

  return {
    id: val.id || id,
    code: String(val.code || '').trim().toUpperCase(),
    name: String(val.name || 'Voucher').trim(),
    description: normalizeOptionalText(val.description),
    discount_type: discountType,
    discount_value: discountValue,
    max_discount_amount: discountType === 'percentage' ? maxDiscount : null,
    min_transaction_amount: minTx,
    applicable_tarif_ids: normalizeStringArray(val.applicable_tarif_ids),
    applicable_invoice_types: normalizeInvoiceTypes(val.applicable_invoice_types),
    allowed_user_ids: normalizeStringArray(val.allowed_user_ids),
    max_total_uses: maxTotal,
    max_uses_per_user: maxPerUser,
    reserved_count: Math.max(0, Math.floor(Number(val.reserved_count || 0))),
    redeemed_count: Math.max(0, Math.floor(Number(val.redeemed_count || 0))),
    total_discount_given: Math.max(0, Math.round(Number(val.total_discount_given || 0))),
    valid_from: val.valid_from || new Date(0).toISOString(),
    valid_until: val.valid_until || null,
    is_public: Boolean(val.is_public),
    is_active: val.is_active !== undefined ? Boolean(val.is_active) : true,
    created_by: val.created_by || 'super_admin',
    created_at: val.created_at || new Date(0).toISOString(),
    updated_at: val.updated_at || val.created_at || new Date(0).toISOString(),
  };
}

export function computeVoucherStatus(
  voucher: VoucherRecord,
  nowMs = Date.now()
): VoucherComputedStatus {
  if (!voucher.is_active) return 'inactive';
  const fromMs = Date.parse(voucher.valid_from);
  if (Number.isFinite(fromMs) && nowMs < fromMs) return 'scheduled';
  if (voucher.valid_until) {
    const untilMs = Date.parse(voucher.valid_until);
    if (Number.isFinite(untilMs) && nowMs > untilMs) return 'expired';
  }
  if (
    voucher.max_total_uses !== null &&
    voucher.reserved_count + voucher.redeemed_count >= voucher.max_total_uses
  ) {
    return 'exhausted';
  }
  return 'active';
}

export function computeRemainingUses(voucher: VoucherRecord): number | null {
  if (voucher.max_total_uses === null) return null;
  return Math.max(0, voucher.max_total_uses - (voucher.reserved_count + voucher.redeemed_count));
}

export function enrichVoucher(voucher: VoucherRecord, nowMs = Date.now()): VoucherWithMeta {
  return {
    ...voucher,
    computed_status: computeVoucherStatus(voucher, nowMs),
    remaining_uses: computeRemainingUses(voucher),
    has_usages: voucher.reserved_count + voucher.redeemed_count > 0,
  };
}

export function calculateVoucherDiscount(
  voucher: Pick<VoucherRecord, 'discount_type' | 'discount_value' | 'max_discount_amount'>,
  subtotal: number
): number {
  const safeSubtotal = Math.max(0, Math.round(subtotal));
  if (safeSubtotal <= 0) return 0;

  let rawDiscount = 0;
  if (voucher.discount_type === 'fixed') {
    rawDiscount = Math.round(voucher.discount_value);
  } else {
    rawDiscount = Math.floor((safeSubtotal * voucher.discount_value) / 100);
    if (voucher.max_discount_amount !== null && voucher.max_discount_amount > 0) {
      rawDiscount = Math.min(rawDiscount, Math.round(voucher.max_discount_amount));
    }
  }

  return Math.max(0, Math.min(safeSubtotal, rawDiscount));
}

async function acquireVoucherLock(voucherId: string): Promise<() => Promise<void>> {
  const lockKey = `${VOUCHER_LOCK_PREFIX}${voucherId}`;
  let acquiredViaRedis = false;

  try {
    const res = await redisConnection.set(lockKey, '1', 'EX', 20, 'NX');
    if (res === 'OK') {
      acquiredViaRedis = true;
    } else {
      throw new VoucherServiceError(
        'Voucher sedang diproses oleh transaksi lain. Silakan coba beberapa detik lagi.',
        409
      );
    }
  } catch (err) {
    if (err instanceof VoucherServiceError) throw err;
    logger.warn({ err, voucherId }, 'Redis voucher lock unavailable, falling back to in-memory lock');
    if (inMemoryVoucherLocks.has(voucherId)) {
      throw new VoucherServiceError(
        'Voucher sedang diproses oleh transaksi lain. Silakan coba beberapa detik lagi.',
        409
      );
    }
    inMemoryVoucherLocks.add(voucherId);
  }

  return async () => {
    if (acquiredViaRedis) {
      await redisConnection.del(lockKey).catch(() => {});
    } else {
      inMemoryVoucherLocks.delete(voucherId);
    }
  };
}

export async function checkVoucherValidateRateLimit(userId: string): Promise<void> {
  const key = `${VOUCHER_VALIDATE_RATE_PREFIX}${sanitizeRtdbKey(userId)}`;
  try {
    const count = await redisConnection.incr(key);
    if (count === 1) {
      await redisConnection.expire(key, VALIDATE_RATE_WINDOW_SEC);
    }
    if (count > VALIDATE_RATE_MAX) {
      throw new VoucherServiceError(
        'Terlalu banyak percobaan pengecekan voucher. Silakan tunggu 1 menit sebelum mencoba lagi.',
        429
      );
    }
    return;
  } catch (err) {
    if (err instanceof VoucherServiceError) throw err;
    // Fallback in-memory counter
    const now = Date.now();
    const existing = inMemoryRateCounters.get(key);
    if (!existing || existing.resetAt <= now) {
      inMemoryRateCounters.set(key, { count: 1, resetAt: now + VALIDATE_RATE_WINDOW_SEC * 1000 });
      return;
    }
    existing.count += 1;
    if (existing.count > VALIDATE_RATE_MAX) {
      throw new VoucherServiceError(
        'Terlalu banyak percobaan pengecekan voucher. Silakan tunggu 1 menit sebelum mencoba lagi.',
        429
      );
    }
  }
}

export async function getVoucherById(id: string): Promise<VoucherRecord | null> {
  const db = requireDb();
  const snap = await db.ref(`${VOUCHERS_PATH}/${id}`).get();
  if (!snap.exists()) return null;
  const val = snap.val() as Partial<VoucherRecord> | null;
  if (!val) return null;
  return normalizeStoredVoucher(id, val);
}

export async function getVoucherByCode(rawCode: string): Promise<VoucherRecord | null> {
  const db = requireDb();
  const code = normalizeVoucherCode(rawCode);
  const idxSnap = await db.ref(`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(code)}`).get();
  if (!idxSnap.exists()) return null;
  const voucherId = String(idxSnap.val() || '').trim();
  if (!voucherId) return null;
  return getVoucherById(voucherId);
}

async function fetchAllVouchers(): Promise<VoucherRecord[]> {
  const db = requireDb();
  const snap = await db.ref(VOUCHERS_PATH).get();
  const items: VoucherRecord[] = [];
  snap.forEach((child) => {
    const val = child.val() as Partial<VoucherRecord> | null;
    if (!val || !child.key) return;
    items.push(normalizeStoredVoucher(child.key, val));
  });
  return items;
}

export async function listVouchers(filters?: ListVoucherFilters): Promise<{
  items: VoucherWithMeta[];
  summary: {
    total: number;
    active: number;
    total_redeemed: number;
    total_reserved: number;
    total_discount_given: number;
  };
}> {
  const all = await fetchAllVouchers();
  const nowMs = Date.now();
  const enrichedAll = all.map((v) => enrichVoucher(v, nowMs));

  const summary = {
    total: enrichedAll.length,
    active: enrichedAll.filter((v) => v.computed_status === 'active').length,
    total_redeemed: enrichedAll.reduce((acc, v) => acc + v.redeemed_count, 0),
    total_reserved: enrichedAll.reduce((acc, v) => acc + v.reserved_count, 0),
    total_discount_given: enrichedAll.reduce((acc, v) => acc + v.total_discount_given, 0),
  };

  let filtered = enrichedAll;
  if (filters?.status) {
    filtered = filtered.filter((v) => v.computed_status === filters.status);
  }
  if (filters?.discount_type) {
    filtered = filtered.filter((v) => v.discount_type === filters.discount_type);
  }
  if (filters?.search) {
    const q = filters.search.trim().toLowerCase();
    if (q) {
      filtered = filtered.filter(
        (v) =>
          v.code.toLowerCase().includes(q) ||
          v.name.toLowerCase().includes(q) ||
          (v.description && v.description.toLowerCase().includes(q))
      );
    }
  }

  filtered.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  return { items: filtered, summary };
}

function validateDiscountConfig(
  discountType: VoucherDiscountType,
  discountValue: number,
  maxDiscountAmount: number | null
): void {
  if (discountType === 'percentage') {
    if (!Number.isFinite(discountValue) || discountValue <= 0 || discountValue > 100) {
      throw new VoucherServiceError(
        'Nilai diskon persentase harus berada di antara 1% hingga 100%.',
        400
      );
    }
    if (maxDiscountAmount !== null && (!Number.isFinite(maxDiscountAmount) || maxDiscountAmount < 1)) {
      throw new VoucherServiceError('Maksimal potongan harus berupa angka lebih dari 0.', 400);
    }
  } else {
    if (!Number.isFinite(discountValue) || discountValue < 1) {
      throw new VoucherServiceError('Nilai diskon nominal minimal Rp1.', 400);
    }
  }
}

export async function createVoucher(
  input: CreateVoucherInput,
  actor: VoucherActor
): Promise<VoucherWithMeta> {
  const db = requireDb();

  let code: string;
  if (input.auto_generate_code || !input.code?.trim()) {
    let candidate = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      candidate = generateVoucherCode(input.code_prefix);
      const existsSnap = await db
        .ref(`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(candidate)}`)
        .get();
      if (!existsSnap.exists()) break;
      candidate = '';
    }
    if (!candidate) {
      throw new VoucherServiceError('Gagal menghasilkan kode voucher unik. Silakan coba lagi.', 500);
    }
    code = candidate;
  } else {
    code = normalizeVoucherCode(input.code);
    const existsSnap = await db.ref(`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(code)}`).get();
    if (existsSnap.exists()) {
      throw new VoucherServiceError(`Kode voucher "${code}" sudah digunakan.`, 409);
    }
  }

  const maxDiscount =
    input.discount_type === 'percentage' &&
    input.max_discount_amount !== undefined &&
    input.max_discount_amount !== null
      ? Math.round(input.max_discount_amount)
      : null;

  validateDiscountConfig(input.discount_type, input.discount_value, maxDiscount);

  const nowIso = new Date().toISOString();
  const validFrom = input.valid_from ? normalizeIsoDate(input.valid_from, 'mulai berlaku') : nowIso;
  const validUntil = input.valid_until
    ? normalizeIsoDate(input.valid_until, 'berakhir')
    : null;

  if (validUntil && Date.parse(validUntil) <= Date.parse(validFrom)) {
    throw new VoucherServiceError('Tanggal berakhir harus lebih besar dari tanggal mulai berlaku.', 400);
  }

  const id = generateVoucherId();
  const record: VoucherRecord = {
    id,
    code,
    name: input.name.trim(),
    description: normalizeOptionalText(input.description),
    discount_type: input.discount_type,
    discount_value:
      input.discount_type === 'fixed'
        ? Math.round(input.discount_value)
        : Math.round(input.discount_value * 100) / 100,
    max_discount_amount: maxDiscount,
    min_transaction_amount: Math.max(0, Math.round(input.min_transaction_amount ?? 0)),
    applicable_tarif_ids: normalizeStringArray(input.applicable_tarif_ids),
    applicable_invoice_types: normalizeInvoiceTypes(input.applicable_invoice_types),
    allowed_user_ids: normalizeStringArray(input.allowed_user_ids),
    max_total_uses:
      input.max_total_uses !== undefined && input.max_total_uses !== null
        ? Math.floor(input.max_total_uses)
        : null,
    max_uses_per_user: Math.max(1, Math.floor(input.max_uses_per_user ?? 1)),
    reserved_count: 0,
    redeemed_count: 0,
    total_discount_given: 0,
    valid_from: validFrom,
    valid_until: validUntil,
    is_public: Boolean(input.is_public),
    is_active: input.is_active !== undefined ? Boolean(input.is_active) : true,
    created_by: actor.id,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const updates: Record<string, unknown> = {
    [`${VOUCHERS_PATH}/${id}`]: record,
    [`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(code)}`]: id,
  };
  await db.ref().update(updates);

  logger.info(
    { voucherId: id, code, discountType: record.discount_type, actor: actor.username },
    'Voucher created'
  );

  return enrichVoucher(record);
}

export async function updateVoucher(
  id: string,
  input: UpdateVoucherInput,
  actor: VoucherActor
): Promise<VoucherWithMeta> {
  const db = requireDb();
  const existing = await getVoucherById(id);
  if (!existing) {
    throw new VoucherServiceError('Voucher tidak ditemukan.', 404);
  }

  const usagesSnap = await db.ref(`${VOUCHER_USAGES_BY_VOUCHER_PATH}/${id}`).get();
  const hasAnyUsageHistory =
    usagesSnap.exists() || existing.reserved_count + existing.redeemed_count > 0;

  let nextCode = existing.code;
  if (input.code !== undefined) {
    const normalized = normalizeVoucherCode(input.code);
    if (normalized !== existing.code) {
      if (hasAnyUsageHistory) {
        throw new VoucherServiceError(
          'Kode voucher tidak dapat diubah karena sudah pernah digunakan atau direservasi.',
          409
        );
      }
      const codeSnap = await db.ref(`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(normalized)}`).get();
      if (codeSnap.exists() && String(codeSnap.val()) !== id) {
        throw new VoucherServiceError(`Kode voucher "${normalized}" sudah digunakan.`, 409);
      }
      nextCode = normalized;
    }
  }

  const nextDiscountType = input.discount_type ?? existing.discount_type;
  const nextDiscountValue = input.discount_value ?? existing.discount_value;

  if (
    hasAnyUsageHistory &&
    (nextDiscountType !== existing.discount_type || nextDiscountValue !== existing.discount_value)
  ) {
    throw new VoucherServiceError(
      'Tipe dan nilai diskon tidak dapat diubah setelah voucher pernah digunakan. Buat voucher baru jika ingin mengubah skema diskon.',
      409
    );
  }

  const nextMaxDiscount =
    nextDiscountType === 'percentage'
      ? input.max_discount_amount !== undefined
        ? input.max_discount_amount === null
          ? null
          : Math.round(input.max_discount_amount)
        : existing.max_discount_amount
      : null;

  validateDiscountConfig(nextDiscountType, nextDiscountValue, nextMaxDiscount);

  const nextValidFrom =
    input.valid_from !== undefined
      ? normalizeIsoDate(input.valid_from, 'mulai berlaku')
      : existing.valid_from;
  const nextValidUntil =
    input.valid_until !== undefined
      ? input.valid_until === null
        ? null
        : normalizeIsoDate(input.valid_until, 'berakhir')
      : existing.valid_until;

  if (nextValidUntil && Date.parse(nextValidUntil) <= Date.parse(nextValidFrom)) {
    throw new VoucherServiceError('Tanggal berakhir harus lebih besar dari tanggal mulai berlaku.', 400);
  }

  const nextMaxTotalUses =
    input.max_total_uses !== undefined
      ? input.max_total_uses === null
        ? null
        : Math.floor(input.max_total_uses)
      : existing.max_total_uses;

  if (
    nextMaxTotalUses !== null &&
    nextMaxTotalUses < existing.reserved_count + existing.redeemed_count
  ) {
    throw new VoucherServiceError(
      `Kuota maksimal (${nextMaxTotalUses}) tidak boleh lebih kecil dari jumlah yang sudah digunakan/direservasi (${existing.reserved_count + existing.redeemed_count}).`,
      400
    );
  }

  const updated: VoucherRecord = {
    ...existing,
    code: nextCode,
    name: input.name !== undefined ? input.name.trim() : existing.name,
    description:
      input.description !== undefined ? normalizeOptionalText(input.description) : existing.description,
    discount_type: nextDiscountType,
    discount_value:
      nextDiscountType === 'fixed'
        ? Math.round(nextDiscountValue)
        : Math.round(nextDiscountValue * 100) / 100,
    max_discount_amount: nextMaxDiscount,
    min_transaction_amount:
      input.min_transaction_amount !== undefined
        ? Math.max(0, Math.round(input.min_transaction_amount))
        : existing.min_transaction_amount,
    applicable_tarif_ids:
      input.applicable_tarif_ids !== undefined
        ? normalizeStringArray(input.applicable_tarif_ids)
        : existing.applicable_tarif_ids,
    applicable_invoice_types:
      input.applicable_invoice_types !== undefined
        ? normalizeInvoiceTypes(input.applicable_invoice_types)
        : existing.applicable_invoice_types,
    allowed_user_ids:
      input.allowed_user_ids !== undefined
        ? normalizeStringArray(input.allowed_user_ids)
        : existing.allowed_user_ids,
    max_total_uses: nextMaxTotalUses,
    max_uses_per_user:
      input.max_uses_per_user !== undefined
        ? Math.max(1, Math.floor(input.max_uses_per_user))
        : existing.max_uses_per_user,
    valid_from: nextValidFrom,
    valid_until: nextValidUntil,
    is_public: input.is_public !== undefined ? Boolean(input.is_public) : existing.is_public,
    is_active: input.is_active !== undefined ? Boolean(input.is_active) : existing.is_active,
    updated_at: new Date().toISOString(),
  };

  const updates: Record<string, unknown> = {
    [`${VOUCHERS_PATH}/${id}`]: updated,
  };
  if (nextCode !== existing.code) {
    updates[`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(existing.code)}`] = null;
    updates[`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(nextCode)}`] = id;
  }

  await db.ref().update(updates);

  logger.info({ voucherId: id, code: updated.code, actor: actor.username }, 'Voucher updated');

  return enrichVoucher(updated);
}

export async function deleteVoucher(id: string, actor: VoucherActor): Promise<void> {
  const db = requireDb();
  const existing = await getVoucherById(id);
  if (!existing) {
    throw new VoucherServiceError('Voucher tidak ditemukan.', 404);
  }

  const usagesSnap = await db.ref(`${VOUCHER_USAGES_BY_VOUCHER_PATH}/${id}`).get();
  if (usagesSnap.exists() || existing.reserved_count + existing.redeemed_count > 0) {
    throw new VoucherServiceError(
      'Voucher sudah pernah digunakan atau direservasi pada transaksi. Nonaktifkan voucher (is_active = false) sebagai gantinya demi menjaga riwayat audit.',
      409
    );
  }

  const updates: Record<string, unknown> = {
    [`${VOUCHERS_PATH}/${id}`]: null,
    [`${VOUCHER_CODE_INDEX_PATH}/${sanitizeRtdbKey(existing.code)}`]: null,
  };
  await db.ref().update(updates);

  logger.info({ voucherId: id, code: existing.code, actor: actor.username }, 'Voucher deleted');
}

export async function listVoucherUsages(voucherId: string): Promise<VoucherUsageRecord[]> {
  const db = requireDb();
  const existing = await getVoucherById(voucherId);
  if (!existing) {
    throw new VoucherServiceError('Voucher tidak ditemukan.', 404);
  }

  const idxSnap = await db.ref(`${VOUCHER_USAGES_BY_VOUCHER_PATH}/${voucherId}`).get();
  const usageIds: string[] = [];
  idxSnap.forEach((child) => {
    if (child.key) usageIds.push(child.key);
  });

  if (usageIds.length === 0) return [];

  const records = await Promise.all(
    usageIds.map(async (uid) => {
      const snap = await db.ref(`${VOUCHER_USAGES_PATH}/${uid}`).get();
      return snap.exists() ? (snap.val() as VoucherUsageRecord) : null;
    })
  );

  return records
    .filter((r): r is VoucherUsageRecord => r !== null)
    .sort((a, b) => Date.parse(b.reserved_at) - Date.parse(a.reserved_at));
}

async function countActiveUserVoucherUsages(userId: string, voucherId: string): Promise<number> {
  const db = requireDb();
  const idxSnap = await db
    .ref(`${VOUCHER_USAGES_BY_USER_PATH}/${sanitizeRtdbKey(userId)}/${voucherId}`)
    .get();
  if (!idxSnap.exists()) return 0;

  const usageIds: string[] = [];
  idxSnap.forEach((child) => {
    if (child.key) usageIds.push(child.key);
  });

  if (usageIds.length === 0) return 0;

  const usages = await Promise.all(
    usageIds.map(async (uid) => {
      const snap = await db.ref(`${VOUCHER_USAGES_PATH}/${uid}`).get();
      return snap.exists() ? (snap.val() as VoucherUsageRecord) : null;
    })
  );

  return usages.filter((u) => u && (u.status === 'reserved' || u.status === 'redeemed')).length;
}

async function evaluateVoucherEligibility(params: {
  voucher: VoucherRecord;
  userId: string;
  tarif: TarifAppRecord;
  qty: number;
  invoiceType: VoucherInvoiceType;
  nowMs?: number;
}): Promise<{ ok: true; subtotal: number; discountAmount: number; totalAmount: number } | { ok: false; statusCode: number; reason: string }> {
  const { voucher, userId, tarif, qty, invoiceType } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!tarif.is_active) {
    return { ok: false, statusCode: 400, reason: 'Paket tarif tidak aktif.' };
  }
  if (tarif.unit !== 'IDR') {
    return { ok: false, statusCode: 400, reason: 'Voucher hanya berlaku untuk paket bermata uang IDR.' };
  }

  if (!voucher.is_active) {
    return { ok: false, statusCode: 400, reason: 'Voucher sedang tidak aktif.' };
  }

  const fromMs = Date.parse(voucher.valid_from);
  if (Number.isFinite(fromMs) && nowMs < fromMs) {
    return { ok: false, statusCode: 400, reason: 'Voucher belum memasuki masa berlaku.' };
  }

  if (voucher.valid_until) {
    const untilMs = Date.parse(voucher.valid_until);
    if (Number.isFinite(untilMs) && nowMs > untilMs) {
      return { ok: false, statusCode: 400, reason: 'Masa berlaku voucher sudah berakhir.' };
    }
  }

  if (!voucher.applicable_invoice_types.includes(invoiceType)) {
    const label = invoiceType === 'initial' ? 'langganan baru' : 'perpanjangan langganan';
    return { ok: false, statusCode: 400, reason: `Voucher ini tidak berlaku untuk ${label}.` };
  }

  if (
    voucher.applicable_tarif_ids &&
    voucher.applicable_tarif_ids.length > 0 &&
    !voucher.applicable_tarif_ids.includes(tarif.id)
  ) {
    return {
      ok: false,
      statusCode: 400,
      reason: `Voucher tidak berlaku untuk paket "${tarif.name}".`,
    };
  }

  if (
    voucher.allowed_user_ids &&
    voucher.allowed_user_ids.length > 0 &&
    !voucher.allowed_user_ids.includes(userId)
  ) {
    return {
      ok: false,
      statusCode: 403,
      reason: 'Voucher ini bersifat khusus dan tidak tersedia untuk akun Anda.',
    };
  }

  const unitPrice = Math.round(tarif.price);
  const subtotal = Math.round(unitPrice * qty);
  if (subtotal <= 0) {
    return { ok: false, statusCode: 400, reason: 'Voucher tidak diperlukan untuk paket gratis.' };
  }

  if (subtotal < voucher.min_transaction_amount) {
    return {
      ok: false,
      statusCode: 400,
      reason: `Minimal transaksi untuk voucher ini adalah ${formatRp(voucher.min_transaction_amount)}.`,
    };
  }

  if (
    voucher.max_total_uses !== null &&
    voucher.reserved_count + voucher.redeemed_count >= voucher.max_total_uses
  ) {
    return { ok: false, statusCode: 409, reason: 'Kuota penggunaan voucher sudah habis.' };
  }

  const userUsed = await countActiveUserVoucherUsages(userId, voucher.id);
  if (userUsed >= voucher.max_uses_per_user) {
    return {
      ok: false,
      statusCode: 409,
      reason: `Anda sudah mencapai batas penggunaan voucher ini (maksimal ${voucher.max_uses_per_user}x per akun).`,
    };
  }

  const discountAmount = calculateVoucherDiscount(voucher, subtotal);
  const totalAmount = Math.max(0, subtotal - discountAmount);

  return { ok: true, subtotal, discountAmount, totalAmount };
}

export async function validateVoucherForCheckout(params: {
  code: string;
  userId: string;
  tarifId: string;
  qty: number;
  invoiceType: VoucherInvoiceType;
}): Promise<VoucherValidationResult> {
  const voucher = await getVoucherByCode(params.code);
  if (!voucher) {
    throw new VoucherServiceError('Kode voucher tidak ditemukan.', 404);
  }

  const tarif = await getTarifById(params.tarifId);
  if (!tarif) {
    throw new VoucherServiceError('Paket tarif tidak ditemukan.', 404);
  }

  const check = await evaluateVoucherEligibility({
    voucher,
    userId: params.userId,
    tarif,
    qty: params.qty,
    invoiceType: params.invoiceType,
  });

  if (!check.ok) {
    throw new VoucherServiceError(check.reason, check.statusCode);
  }

  return {
    voucher,
    pricing: {
      unit_price: Math.round(tarif.price),
      qty: params.qty,
      subtotal: check.subtotal,
      discount_amount: check.discountAmount,
      total_amount: check.totalAmount,
      currency: tarif.unit,
    },
  };
}

export async function listAvailableVouchersForCheckout(params: {
  userId: string;
  tarifId?: string;
  qty?: number;
  invoiceType?: VoucherInvoiceType;
}): Promise<AvailableVoucherItem[]> {
  const all = await fetchAllVouchers();
  const nowMs = Date.now();

  const publicCandidates = all.filter((v) => {
    if (!v.is_public) return false;
    if (computeVoucherStatus(v, nowMs) !== 'active') return false;
    if (v.allowed_user_ids && v.allowed_user_ids.length > 0 && !v.allowed_user_ids.includes(params.userId)) {
      return false;
    }
    return true;
  });

  if (publicCandidates.length === 0) return [];

  const tarif = params.tarifId ? await getTarifById(params.tarifId) : null;
  const qty = params.qty && params.qty >= 1 ? Math.floor(params.qty) : 1;
  const invoiceType: VoucherInvoiceType = params.invoiceType ?? 'initial';

  const items = await Promise.all(
    publicCandidates.map(async (v): Promise<AvailableVoucherItem> => {
      const remaining = computeRemainingUses(v);
      if (!tarif) {
        const userUsed = await countActiveUserVoucherUsages(params.userId, v.id);
        const eligible = userUsed < v.max_uses_per_user;
        return {
          id: v.id,
          code: v.code,
          name: v.name,
          description: v.description,
          discount_type: v.discount_type,
          discount_value: v.discount_value,
          max_discount_amount: v.max_discount_amount,
          min_transaction_amount: v.min_transaction_amount,
          applicable_tarif_ids: v.applicable_tarif_ids,
          applicable_invoice_types: v.applicable_invoice_types,
          valid_until: v.valid_until,
          remaining_uses: remaining,
          eligible,
          estimated_discount: null,
          ineligible_reason: eligible ? null : 'Batas penggunaan akun Anda sudah tercapai.',
        };
      }

      const check = await evaluateVoucherEligibility({
        voucher: v,
        userId: params.userId,
        tarif,
        qty,
        invoiceType,
        nowMs,
      });

      return {
        id: v.id,
        code: v.code,
        name: v.name,
        description: v.description,
        discount_type: v.discount_type,
        discount_value: v.discount_value,
        max_discount_amount: v.max_discount_amount,
        min_transaction_amount: v.min_transaction_amount,
        applicable_tarif_ids: v.applicable_tarif_ids,
        applicable_invoice_types: v.applicable_invoice_types,
        valid_until: v.valid_until,
        remaining_uses: remaining,
        eligible: check.ok,
        estimated_discount: check.ok ? check.discountAmount : null,
        ineligible_reason: check.ok ? null : check.reason,
      };
    })
  );

  return items.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return (b.estimated_discount ?? 0) - (a.estimated_discount ?? 0);
  });
}

export async function reserveVoucherForInvoice(params: {
  code: string;
  userId: string;
  tarif: TarifAppRecord;
  qty: number;
  invoiceType: VoucherInvoiceType;
  subscriptionId: string;
  invoiceId: string;
  invoiceNumber: string;
}): Promise<InvoiceVoucherSnapshot> {
  const db = requireDb();
  const initialLookup = await getVoucherByCode(params.code);
  if (!initialLookup) {
    throw new VoucherServiceError('Kode voucher tidak ditemukan.', 404);
  }

  const releaseLock = await acquireVoucherLock(initialLookup.id);
  try {
    // Re-read fresh record inside distributed lock
    const voucher = await getVoucherById(initialLookup.id);
    if (!voucher) {
      throw new VoucherServiceError('Kode voucher tidak ditemukan.', 404);
    }

    const check = await evaluateVoucherEligibility({
      voucher,
      userId: params.userId,
      tarif: params.tarif,
      qty: params.qty,
      invoiceType: params.invoiceType,
    });

    if (!check.ok) {
      throw new VoucherServiceError(check.reason, check.statusCode);
    }

    const usageId = generateVoucherUsageId();
    const nowIso = new Date().toISOString();

    const usage: VoucherUsageRecord = {
      id: usageId,
      voucher_id: voucher.id,
      voucher_code: voucher.code,
      user_id: params.userId,
      subscription_id: params.subscriptionId,
      invoice_id: params.invoiceId,
      invoice_number: params.invoiceNumber,
      invoice_type: params.invoiceType,
      subtotal_amount: check.subtotal,
      discount_amount: check.discountAmount,
      final_amount: check.totalAmount,
      status: 'reserved',
      reserved_at: nowIso,
      redeemed_at: null,
      released_at: null,
      release_reason: null,
    };

    const updates: Record<string, unknown> = {
      [`${VOUCHER_USAGES_PATH}/${usageId}`]: usage,
      [`${VOUCHER_USAGES_BY_VOUCHER_PATH}/${voucher.id}/${usageId}`]: true,
      [`${VOUCHER_USAGES_BY_USER_PATH}/${sanitizeRtdbKey(params.userId)}/${voucher.id}/${usageId}`]: true,
      [`${INVOICE_VOUCHER_USAGE_PATH}/${params.invoiceId}`]: usageId,
      [`${VOUCHERS_PATH}/${voucher.id}/reserved_count`]: voucher.reserved_count + 1,
      [`${VOUCHERS_PATH}/${voucher.id}/updated_at`]: nowIso,
    };

    await db.ref().update(updates);

    logger.info(
      {
        voucherId: voucher.id,
        code: voucher.code,
        usageId,
        invoiceId: params.invoiceId,
        discountAmount: check.discountAmount,
      },
      'Voucher quota reserved for invoice'
    );

    return {
      usage_id: usageId,
      voucher_id: voucher.id,
      code: voucher.code,
      name: voucher.name,
      discount_type: voucher.discount_type,
      discount_value: voucher.discount_value,
      max_discount_amount: voucher.max_discount_amount,
      discount_amount: check.discountAmount,
    };
  } finally {
    await releaseLock();
  }
}

export async function redeemVoucherUsageByInvoice(invoiceId: string): Promise<void> {
  const db = getFirebaseDatabase();
  if (!db) return;

  const idxSnap = await db.ref(`${INVOICE_VOUCHER_USAGE_PATH}/${invoiceId}`).get();
  if (!idxSnap.exists()) return;
  const usageId = String(idxSnap.val() || '').trim();
  if (!usageId) return;

  const usageSnap = await db.ref(`${VOUCHER_USAGES_PATH}/${usageId}`).get();
  if (!usageSnap.exists()) return;
  const usage = usageSnap.val() as VoucherUsageRecord;
  if (!usage || usage.status !== 'reserved') return;

  const releaseLock = await acquireVoucherLock(usage.voucher_id);
  try {
    const [freshUsageSnap, voucher] = await Promise.all([
      db.ref(`${VOUCHER_USAGES_PATH}/${usageId}`).get(),
      getVoucherById(usage.voucher_id),
    ]);
    if (!freshUsageSnap.exists()) return;
    const freshUsage = freshUsageSnap.val() as VoucherUsageRecord;
    if (!freshUsage || freshUsage.status !== 'reserved') return;

    const nowIso = new Date().toISOString();
    const updates: Record<string, unknown> = {
      [`${VOUCHER_USAGES_PATH}/${usageId}/status`]: 'redeemed',
      [`${VOUCHER_USAGES_PATH}/${usageId}/redeemed_at`]: nowIso,
    };

    if (voucher) {
      updates[`${VOUCHERS_PATH}/${voucher.id}/reserved_count`] = Math.max(0, voucher.reserved_count - 1);
      updates[`${VOUCHERS_PATH}/${voucher.id}/redeemed_count`] = voucher.redeemed_count + 1;
      updates[`${VOUCHERS_PATH}/${voucher.id}/total_discount_given`] =
        voucher.total_discount_given + Math.max(0, Math.round(freshUsage.discount_amount));
      updates[`${VOUCHERS_PATH}/${voucher.id}/updated_at`] = nowIso;
    }

    await db.ref().update(updates);
    logger.info(
      { voucherId: usage.voucher_id, usageId, invoiceId },
      'Voucher usage redeemed'
    );
  } catch (err) {
    logger.warn({ err, invoiceId, usageId }, 'Failed to redeem voucher usage');
  } finally {
    await releaseLock();
  }
}

export async function releaseVoucherUsageByInvoice(
  invoiceId: string,
  reason: string
): Promise<void> {
  const db = getFirebaseDatabase();
  if (!db) return;

  const idxSnap = await db.ref(`${INVOICE_VOUCHER_USAGE_PATH}/${invoiceId}`).get();
  if (!idxSnap.exists()) return;
  const usageId = String(idxSnap.val() || '').trim();
  if (!usageId) return;

  const usageSnap = await db.ref(`${VOUCHER_USAGES_PATH}/${usageId}`).get();
  if (!usageSnap.exists()) return;
  const usage = usageSnap.val() as VoucherUsageRecord;
  if (!usage || usage.status !== 'reserved') return;

  const releaseLock = await acquireVoucherLock(usage.voucher_id);
  try {
    const [freshUsageSnap, voucher] = await Promise.all([
      db.ref(`${VOUCHER_USAGES_PATH}/${usageId}`).get(),
      getVoucherById(usage.voucher_id),
    ]);
    if (!freshUsageSnap.exists()) return;
    const freshUsage = freshUsageSnap.val() as VoucherUsageRecord;
    if (!freshUsage || freshUsage.status !== 'reserved') return;

    const nowIso = new Date().toISOString();
    const updates: Record<string, unknown> = {
      [`${VOUCHER_USAGES_PATH}/${usageId}/status`]: 'released',
      [`${VOUCHER_USAGES_PATH}/${usageId}/released_at`]: nowIso,
      [`${VOUCHER_USAGES_PATH}/${usageId}/release_reason`]: reason,
    };

    if (voucher) {
      updates[`${VOUCHERS_PATH}/${voucher.id}/reserved_count`] = Math.max(0, voucher.reserved_count - 1);
      updates[`${VOUCHERS_PATH}/${voucher.id}/updated_at`] = nowIso;
    }

    await db.ref().update(updates);
    logger.info(
      { voucherId: usage.voucher_id, usageId, invoiceId, reason },
      'Voucher usage released'
    );
  } catch (err) {
    logger.warn({ err, invoiceId, usageId, reason }, 'Failed to release voucher usage');
  } finally {
    await releaseLock();
  }
}
