import crypto from 'node:crypto';
import { getFirebaseDatabase } from './firebaseDb.js';
import { logger } from '../utils/logger.js';

export const TARIF_BILLED_CYCLES = ['monthly', 'yearly'] as const;
export type TarifBilledCycle = (typeof TARIF_BILLED_CYCLES)[number];

export const COMMON_CURRENCIES = ['IDR', 'USD', 'EUR', 'SGD', 'MYR', 'GBP', 'AUD', 'JPY'] as const;

export interface TarifLimits {
  max_sessions: number | null;
  max_messages_per_month: number | null;
  max_api_keys: number | null;
  allow_broadcast: boolean;
  max_contacts?: number | null;
  max_contact_groups?: number | null;
}

export interface TarifAppRecord {
  id: string;
  name: string;
  description: string | null;
  price: number;
  original_price: number | null;
  unit: string;
  billed: TarifBilledCycle;
  badge: string | null;
  features: string[];
  limits: TarifLimits;
  trial_days: number;
  sort_order: number;
  is_active: boolean;
  created_at: string;
  update_at: string;
}

export interface CreateTarifInput {
  name: string;
  description?: string | null;
  price: number;
  original_price?: number | null;
  unit?: string;
  billed: TarifBilledCycle;
  badge?: string | null;
  features?: string[];
  limits?: Partial<TarifLimits>;
  trial_days?: number;
  sort_order?: number;
  is_active?: boolean;
}

export interface UpdateTarifInput {
  name?: string;
  description?: string | null;
  price?: number;
  original_price?: number | null;
  unit?: string;
  billed?: TarifBilledCycle;
  badge?: string | null;
  features?: string[];
  limits?: Partial<TarifLimits>;
  trial_days?: number;
  sort_order?: number;
  is_active?: boolean;
}

export interface ListTarifFilters {
  unit?: string;
  billed?: TarifBilledCycle;
  is_active?: boolean;
  search?: string;
}

export interface TarifActor {
  id: string;
  username: string;
}

export class TarifServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'TarifServiceError';
  }
}

const TARIF_APPS_PATH = 'whatsapp/tarif_apps';

function requireDb() {
  const db = getFirebaseDatabase();
  if (!db) {
    throw new TarifServiceError(
      'Firebase Realtime Database belum dikonfigurasi. Manajemen tarif memerlukan koneksi database.',
      503
    );
  }
  return db;
}

function generateTarifId(): string {
  return `trf_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeCurrency(unit?: string | null): string {
  const cleaned = String(unit || 'IDR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'IDR';
}

function normalizePrice(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeOptionalPrice(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  return normalizePrice(value);
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeFeatures(features?: unknown): string[] {
  if (!Array.isArray(features)) return [];
  return features
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0)
    .slice(0, 20);
}

function normalizeLimitNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) return null;
  return Math.floor(num);
}

function normalizeLimits(
  input?: Partial<TarifLimits> | null,
  fallback?: TarifLimits
): TarifLimits {
  const base: TarifLimits = fallback ?? {
    max_sessions: null,
    max_messages_per_month: null,
    max_api_keys: null,
    allow_broadcast: true,
    max_contacts: null,
    max_contact_groups: null,
  };

  if (!input) {
    return {
      ...base,
      max_contacts: base.max_contacts ?? null,
      max_contact_groups: base.max_contact_groups ?? null,
    };
  }

  return {
    max_sessions:
      input.max_sessions !== undefined ? normalizeLimitNumber(input.max_sessions) : base.max_sessions,
    max_messages_per_month:
      input.max_messages_per_month !== undefined
        ? normalizeLimitNumber(input.max_messages_per_month)
        : base.max_messages_per_month,
    max_api_keys:
      input.max_api_keys !== undefined ? normalizeLimitNumber(input.max_api_keys) : base.max_api_keys,
    allow_broadcast:
      input.allow_broadcast !== undefined ? Boolean(input.allow_broadcast) : base.allow_broadcast,
    max_contacts:
      input.max_contacts !== undefined
        ? normalizeLimitNumber(input.max_contacts)
        : (base.max_contacts ?? null),
    max_contact_groups:
      input.max_contact_groups !== undefined
        ? normalizeLimitNumber(input.max_contact_groups)
        : (base.max_contact_groups ?? null),
  };
}

function normalizeStoredRecord(id: string, val: Partial<TarifAppRecord>): TarifAppRecord {
  const billed: TarifBilledCycle = TARIF_BILLED_CYCLES.includes(val.billed as TarifBilledCycle)
    ? (val.billed as TarifBilledCycle)
    : 'monthly';

  const price = typeof val.price === 'number' && Number.isFinite(val.price) && val.price >= 0
    ? normalizePrice(val.price)
    : 0;

  const originalPrice =
    typeof val.original_price === 'number' && Number.isFinite(val.original_price) && val.original_price >= price
      ? normalizePrice(val.original_price)
      : null;

  const trialDays =
    typeof val.trial_days === 'number' && Number.isFinite(val.trial_days) && val.trial_days >= 0
      ? Math.min(365, Math.floor(val.trial_days))
      : 0;

  const sortOrder =
    typeof val.sort_order === 'number' && Number.isFinite(val.sort_order) && val.sort_order >= 0
      ? Math.floor(val.sort_order)
      : 0;

  return {
    id: val.id || id,
    name: (val.name || 'Unnamed Plan').trim(),
    description: normalizeOptionalText(val.description),
    price,
    original_price: originalPrice,
    unit: normalizeCurrency(val.unit),
    billed,
    badge: normalizeOptionalText(val.badge),
    features: normalizeFeatures(val.features),
    limits: normalizeLimits(val.limits),
    trial_days: trialDays,
    sort_order: sortOrder,
    is_active: val.is_active !== undefined ? Boolean(val.is_active) : true,
    created_at: val.created_at || new Date(0).toISOString(),
    update_at: val.update_at || val.created_at || new Date(0).toISOString(),
  };
}

function buildCompositeKey(name: string, unit: string, billed: TarifBilledCycle): string {
  return `${name.trim().toLowerCase()}::${unit.trim().toUpperCase()}::${billed}`;
}

async function fetchAllTarifs(): Promise<TarifAppRecord[]> {
  const db = requireDb();
  const snapshot = await db.ref(TARIF_APPS_PATH).get();
  const items: TarifAppRecord[] = [];

  snapshot.forEach((child) => {
    const val = child.val() as Partial<TarifAppRecord> | null;
    if (!val || !child.key) return;
    items.push(normalizeStoredRecord(child.key, val));
  });

  return items;
}

function sortTarifs(items: TarifAppRecord[]): TarifAppRecord[] {
  return items.sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
    if (a.price !== b.price) return a.price - b.price;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });
}

export async function listTarifs(filters?: ListTarifFilters): Promise<TarifAppRecord[]> {
  const all = await fetchAllTarifs();
  const unitFilter = filters?.unit ? filters.unit.trim().toUpperCase() : undefined;
  const searchFilter = filters?.search ? filters.search.trim().toLowerCase() : undefined;

  const filtered = all.filter((item) => {
    if (filters?.is_active !== undefined && item.is_active !== filters.is_active) {
      return false;
    }
    if (unitFilter && item.unit !== unitFilter) {
      return false;
    }
    if (filters?.billed && item.billed !== filters.billed) {
      return false;
    }
    if (searchFilter) {
      const haystack = [
        item.name,
        item.description || '',
        item.badge || '',
        ...item.features,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(searchFilter)) {
        return false;
      }
    }
    return true;
  });

  return sortTarifs(filtered);
}

export async function getTarifById(
  id: string,
  options?: { includeInactive?: boolean }
): Promise<TarifAppRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${TARIF_APPS_PATH}/${id}`).get();
  const val = snapshot.val() as Partial<TarifAppRecord> | null;

  if (!val) {
    throw new TarifServiceError('Tarif tidak ditemukan.', 404);
  }

  const record = normalizeStoredRecord(id, val);
  if (!record.is_active && !options?.includeInactive) {
    throw new TarifServiceError('Tarif tidak ditemukan.', 404);
  }

  return record;
}

export async function createTarif(
  input: CreateTarifInput,
  actor?: TarifActor
): Promise<TarifAppRecord> {
  const db = requireDb();
  const name = input.name.trim();
  const unit = normalizeCurrency(input.unit);
  const billed = input.billed;
  const price = normalizePrice(input.price);
  const originalPrice = normalizeOptionalPrice(input.original_price);

  if (originalPrice !== null && originalPrice < price) {
    throw new TarifServiceError(
      'Harga coret (original_price) tidak boleh lebih kecil dari harga jual (price).',
      400
    );
  }

  const existingAll = await fetchAllTarifs();
  const targetKey = buildCompositeKey(name, unit, billed);
  const duplicate = existingAll.find(
    (item) => buildCompositeKey(item.name, item.unit, item.billed) === targetKey
  );
  if (duplicate) {
    throw new TarifServiceError(
      `Tarif "${name}" dengan mata uang ${unit} dan periode ${billed} sudah ada.`,
      409
    );
  }

  const id = generateTarifId();
  const nowIso = new Date().toISOString();

  const record: TarifAppRecord = {
    id,
    name,
    description: normalizeOptionalText(input.description),
    price,
    original_price: originalPrice,
    unit,
    billed,
    badge: normalizeOptionalText(input.badge),
    features: normalizeFeatures(input.features),
    limits: normalizeLimits(input.limits),
    trial_days: input.trial_days !== undefined ? Math.floor(input.trial_days) : 0,
    sort_order: input.sort_order !== undefined ? Math.floor(input.sort_order) : 0,
    is_active: input.is_active !== undefined ? Boolean(input.is_active) : true,
    created_at: nowIso,
    update_at: nowIso,
  };

  await db.ref(`${TARIF_APPS_PATH}/${id}`).set(record);
  logger.info(
    {
      actorId: actor?.id,
      actorUsername: actor?.username,
      tarifId: id,
      name: record.name,
      unit: record.unit,
      billed: record.billed,
      price: record.price,
      isActive: record.is_active,
    },
    'Tarif langganan created'
  );

  return record;
}

export async function updateTarif(
  id: string,
  input: UpdateTarifInput,
  actor?: TarifActor
): Promise<TarifAppRecord> {
  const db = requireDb();
  const snapshot = await db.ref(`${TARIF_APPS_PATH}/${id}`).get();
  const existingVal = snapshot.val() as Partial<TarifAppRecord> | null;

  if (!existingVal) {
    throw new TarifServiceError('Tarif tidak ditemukan.', 404);
  }

  const existing = normalizeStoredRecord(id, existingVal);

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextUnit = input.unit !== undefined ? normalizeCurrency(input.unit) : existing.unit;
  const nextBilled = input.billed !== undefined ? input.billed : existing.billed;
  const nextPrice = input.price !== undefined ? normalizePrice(input.price) : existing.price;
  const nextOriginalPrice =
    input.original_price !== undefined
      ? normalizeOptionalPrice(input.original_price)
      : existing.original_price;

  if (nextOriginalPrice !== null && nextOriginalPrice < nextPrice) {
    throw new TarifServiceError(
      'Harga coret (original_price) tidak boleh lebih kecil dari harga jual (price).',
      400
    );
  }

  if (
    buildCompositeKey(nextName, nextUnit, nextBilled) !==
    buildCompositeKey(existing.name, existing.unit, existing.billed)
  ) {
    const existingAll = await fetchAllTarifs();
    const targetKey = buildCompositeKey(nextName, nextUnit, nextBilled);
    const conflict = existingAll.find(
      (item) => item.id !== id && buildCompositeKey(item.name, item.unit, item.billed) === targetKey
    );
    if (conflict) {
      throw new TarifServiceError(
        `Tarif "${nextName}" dengan mata uang ${nextUnit} dan periode ${nextBilled} sudah ada.`,
        409
      );
    }
  }

  const updated: TarifAppRecord = {
    ...existing,
    name: nextName,
    description:
      input.description !== undefined
        ? normalizeOptionalText(input.description)
        : existing.description,
    price: nextPrice,
    original_price: nextOriginalPrice,
    unit: nextUnit,
    billed: nextBilled,
    badge: input.badge !== undefined ? normalizeOptionalText(input.badge) : existing.badge,
    features: input.features !== undefined ? normalizeFeatures(input.features) : existing.features,
    limits: input.limits !== undefined ? normalizeLimits(input.limits, existing.limits) : existing.limits,
    trial_days:
      input.trial_days !== undefined ? Math.floor(input.trial_days) : existing.trial_days,
    sort_order:
      input.sort_order !== undefined ? Math.floor(input.sort_order) : existing.sort_order,
    is_active: input.is_active !== undefined ? Boolean(input.is_active) : existing.is_active,
    update_at: new Date().toISOString(),
  };

  await db.ref(`${TARIF_APPS_PATH}/${id}`).set(updated);
  logger.info(
    {
      actorId: actor?.id,
      actorUsername: actor?.username,
      tarifId: id,
      name: updated.name,
      unit: updated.unit,
      billed: updated.billed,
      price: updated.price,
      isActive: updated.is_active,
    },
    'Tarif langganan updated'
  );

  return updated;
}

export async function deleteTarif(id: string, actor?: TarifActor): Promise<void> {
  const db = requireDb();
  const snapshot = await db.ref(`${TARIF_APPS_PATH}/${id}`).get();
  const existingVal = snapshot.val() as Partial<TarifAppRecord> | null;

  if (!existingVal) {
    throw new TarifServiceError('Tarif tidak ditemukan.', 404);
  }

  const usageSnap = await db.ref(`whatsapp/tarifSubscriptions/${id}`).limitToFirst(1).get();
  if (usageSnap.exists()) {
    throw new TarifServiceError(
      'Tarif ini sudah digunakan oleh langganan. Nonaktifkan tarif (is_active = false) sebagai gantinya.',
      409
    );
  }

  const existing = normalizeStoredRecord(id, existingVal);
  await db.ref(`${TARIF_APPS_PATH}/${id}`).remove();

  logger.info(
    {
      actorId: actor?.id,
      actorUsername: actor?.username,
      tarifId: id,
      name: existing.name,
      unit: existing.unit,
      billed: existing.billed,
    },
    'Tarif langganan deleted'
  );
}
