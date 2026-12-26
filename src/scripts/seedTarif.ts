import { createTarif, listTarifs, updateTarif, type CreateTarifInput } from '../services/tarifService.js';

const MONTHLY_TARIFS: CreateTarifInput[] = [
  {
    name: 'Starter',
    description: 'Cocok untuk uji coba, notifikasi ringan, dan toko online pemula.',
    price: 49000,
    original_price: 69000,
    unit: 'IDR',
    billed: 'monthly',
    badge: 'Hemat',
    features: [
      '1 Nomor WhatsApp Aktif',
      'Kuota 1.500 Pesan / Bulan',
      'REST API & Webhook Dasar',
      'Manajemen Template Pesan',
      'Log Pengiriman 7 Hari',
    ],
    limits: {
      max_sessions: 1,
      max_messages_per_month: 1500,
      max_api_keys: 1,
      allow_broadcast: false,
    },
    trial_days: 3,
    sort_order: 1,
    is_active: true,
  },
  {
    name: 'Basic',
    description: 'Pilihan utama UMKM & developer untuk notifikasi aktif dan broadcast terukur.',
    price: 99000,
    original_price: 129000,
    unit: 'IDR',
    billed: 'monthly',
    badge: 'Populer',
    features: [
      '1 Nomor WhatsApp Aktif',
      'Kuota 5.000 Pesan / Bulan',
      'REST API & Webhook Realtime',
      'Fitur Broadcast Massal Aktif',
      'Log Pengiriman 30 Hari',
    ],
    limits: {
      max_sessions: 1,
      max_messages_per_month: 5000,
      max_api_keys: 3,
      allow_broadcast: true,
    },
    trial_days: 0,
    sort_order: 2,
    is_active: true,
  },
  {
    name: 'Pro',
    description: 'Untuk tim CS, aplikasi berkembang, dan kampanye broadcast volume menengah.',
    price: 249000,
    original_price: 329000,
    unit: 'IDR',
    billed: 'monthly',
    badge: 'Terlaris',
    features: [
      '3 Nomor WhatsApp Aktif',
      'Kuota 25.000 Pesan / Bulan',
      'REST API, Webhook & Retry Otomatis',
      'Broadcast Terjadwal & Anti-Spam Delay',
      'Multi API Key & Prioritas Queue',
    ],
    limits: {
      max_sessions: 3,
      max_messages_per_month: 25000,
      max_api_keys: 10,
      allow_broadcast: true,
    },
    trial_days: 7,
    sort_order: 3,
    is_active: true,
  },
  {
    name: 'Enterprise',
    description: 'Kapasitas penuh tanpa batas teknis untuk instansi, korporasi, dan SaaS.',
    price: 599000,
    original_price: 799000,
    unit: 'IDR',
    billed: 'monthly',
    badge: 'Unlimited',
    features: [
      'Sesi WhatsApp Unlimited',
      'Pesan / Bulan Unlimited (Fair Use)',
      'API Key & Webhook Unlimited',
      'Broadcast Prioritas & Dedicated Worker',
      'Dukungan Teknis Prioritas (SLA 99,5%)',
    ],
    limits: {
      max_sessions: null,
      max_messages_per_month: null,
      max_api_keys: null,
      allow_broadcast: true,
    },
    trial_days: 7,
    sort_order: 4,
    is_active: true,
  },
];

// Tarif tahunan: (tarif bulanan * 12) dikurangi 20%
const YEARLY_TARIFS: CreateTarifInput[] = MONTHLY_TARIFS.map((plan, index) => {
  const yearlyOriginalPrice = plan.price * 12;
  const yearlyDiscountedPrice = Math.round(yearlyOriginalPrice * 0.8);
  return {
    ...plan,
    price: yearlyDiscountedPrice,
    original_price: yearlyOriginalPrice,
    billed: 'yearly',
    sort_order: MONTHLY_TARIFS.length + index + 1,
  };
});

const DEFAULT_TARIFS: CreateTarifInput[] = [...MONTHLY_TARIFS, ...YEARLY_TARIFS];

async function run() {
  const actor = { id: 'super_admin', username: 'seed_script' };
  const existing = await listTarifs();

  let createdCount = 0;
  let updatedCount = 0;

  for (const plan of DEFAULT_TARIFS) {
    const match = existing.find(
      (item) =>
        item.name.trim().toLowerCase() === plan.name.trim().toLowerCase() &&
        item.unit === (plan.unit || 'IDR') &&
        item.billed === plan.billed
    );

    if (match) {
      await updateTarif(match.id, plan, actor);
      updatedCount += 1;
      console.log(`[UPDATED] ${plan.name} (${plan.unit}/${plan.billed}) -> ${match.id}`);
    } else {
      const created = await createTarif(plan, actor);
      createdCount += 1;
      console.log(`[CREATED] ${plan.name} (${plan.unit}/${plan.billed}) -> ${created.id}`);
    }
  }

  console.log(`\nSelesai! Dibuat: ${createdCount}, Diperbarui: ${updatedCount}.`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Gagal melakukan seed tarif:', err instanceof Error ? err.message : err);
  process.exit(1);
});
