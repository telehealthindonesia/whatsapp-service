import { listTarifs } from '../services/tarifService.js';
import {
  createVoucher,
  getVoucherByCode,
  updateVoucher,
  type CreateVoucherInput,
} from '../services/voucherService.js';

function getArgValue(flag: string): string | null {
  const prefix = `--${flag}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : null;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(`--${flag}`);
}

async function run() {
  const actor = { id: 'super_admin', username: 'seed_script' };

  // Ambil seluruh paket tarif bulanan (monthly) aktif bermata uang IDR
  const monthlyTarifs = await listTarifs({
    unit: 'IDR',
    billed: 'monthly',
    is_active: true,
  });

  if (monthlyTarifs.length === 0) {
    throw new Error(
      'Tidak ditemukan paket tarif bulanan (monthly) IDR yang aktif. Jalankan "npm run seed:tarif" terlebih dahulu.'
    );
  }

  const monthlyTarifIds = monthlyTarifs.map((t) => t.id);
  const monthlyTarifNames = monthlyTarifs.map((t) => t.name).join(', ');

  // Opsi CLI opsional:
  // --code=KODE_CUSTOM   -> pakai kode tertentu (default: FREE100BULANAN)
  // --random             -> generate kode acak unik (prefix FREE100)
  // --user=usr_xxxx      -> kunci voucher khusus untuk 1 user_id tertentu (opsional)
  // --days=30            -> masa berlaku dalam hari (default: 30 hari)
  const useRandom = hasFlag('random');
  const customCode = getArgValue('code');
  const targetUserId = getArgValue('user');
  const daysRaw = Number(getArgValue('days') || '30');
  const validDays = Number.isFinite(daysRaw) && daysRaw >= 1 ? Math.floor(daysRaw) : 30;

  const now = new Date();
  const validUntil = new Date(now.getTime() + validDays * 24 * 60 * 60 * 1000);

  const voucherPayload: CreateVoucherInput = {
    ...(useRandom
      ? { auto_generate_code: true, code_prefix: 'FREE100' }
      : { code: (customCode || 'FREE100BULANAN').toUpperCase() }),
    name: 'Voucher Gratis 100% Langganan Bulanan (1x Pakai)',
    description: `Diskon 100% khusus 1 kali pemakaian oleh 1 user untuk paket langganan bulanan (${monthlyTarifNames}).`,
    discount_type: 'percentage',
    discount_value: 100,
    max_discount_amount: null,
    min_transaction_amount: 0,
    applicable_tarif_ids: monthlyTarifIds,
    applicable_invoice_types: ['initial', 'renewal'],
    allowed_user_ids: targetUserId ? [targetUserId] : null,
    max_total_uses: 1,
    max_uses_per_user: 1,
    valid_from: now.toISOString(),
    valid_until: validUntil.toISOString(),
    is_public: false, // Privat: hanya bisa dipakai user yang diberi kode
    is_active: true,
  };

  if (!useRandom && voucherPayload.code) {
    const existing = await getVoucherByCode(voucherPayload.code);
    if (existing) {
      if (existing.reserved_count + existing.redeemed_count > 0) {
        console.log(
          `[SKIPPED] Voucher ${existing.code} (${existing.id}) sudah pernah digunakan/direservasi. Gunakan flag "--random" atau "--code=KODEBARU" untuk membuat voucher baru.`
        );
        process.exit(0);
      }

      const updated = await updateVoucher(
        existing.id,
        {
          name: voucherPayload.name,
          description: voucherPayload.description,
          discount_type: voucherPayload.discount_type,
          discount_value: voucherPayload.discount_value,
          max_discount_amount: voucherPayload.max_discount_amount,
          min_transaction_amount: voucherPayload.min_transaction_amount,
          applicable_tarif_ids: voucherPayload.applicable_tarif_ids,
          applicable_invoice_types: voucherPayload.applicable_invoice_types,
          allowed_user_ids: voucherPayload.allowed_user_ids,
          max_total_uses: voucherPayload.max_total_uses,
          max_uses_per_user: voucherPayload.max_uses_per_user,
          valid_from: voucherPayload.valid_from,
          valid_until: voucherPayload.valid_until,
          is_public: voucherPayload.is_public,
          is_active: voucherPayload.is_active,
        },
        actor
      );
      console.log(`[UPDATED] Voucher ${updated.code} -> ${updated.id}`);
      console.log(`  Diskon       : 100% (Persentase)`);
      console.log(`  Kuota        : 1x total / 1x per user`);
      console.log(`  Paket Bulanan: ${monthlyTarifNames} (${monthlyTarifIds.length} paket)`);
      console.log(`  Khusus User  : ${targetUserId || 'Bebas (siapa pun pemegang kode, 1 user pertama)'}`);
      console.log(`  Berlaku s/d  : ${updated.valid_until}`);
      process.exit(0);
    }
  }

  const created = await createVoucher(voucherPayload, actor);
  console.log(`[CREATED] Voucher ${created.code} -> ${created.id}`);
  console.log(`  Diskon       : 100% (Persentase)`);
  console.log(`  Kuota        : 1x total / 1x per user`);
  console.log(`  Paket Bulanan: ${monthlyTarifNames} (${monthlyTarifIds.length} paket)`);
  console.log(`  Khusus User  : ${targetUserId || 'Bebas (siapa pun pemegang kode, 1 user pertama)'}`);
  console.log(`  Visibilitas  : Privat (tidak tampil di daftar promo publik)`);
  console.log(`  Berlaku s/d  : ${created.valid_until}`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Gagal melakukan seed voucher:', err instanceof Error ? err.message : err);
  process.exit(1);
});
