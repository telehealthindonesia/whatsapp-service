# Perencanaan Fitur Manajemen Voucher (`vouchers` & `voucher_usages`)

Dokumen ini merupakan spesifikasi perencanaan lengkap untuk pengembangan fitur **Manajemen Voucher Diskon Langganan** yang dikelola oleh **Super Admin** dan digunakan oleh **User** untuk memotong tagihan langganan (baik aktivasi baru maupun perpanjangan) pada layanan **TSI WhatsApp Gateway Service**.

Perencanaan ini dirancang selaras dengan arsitektur dan konvensi codebase saat ini:
- **Backend:** TypeScript, Express 5, Zod, Pino Logger
- **Database:** Firebase Realtime Database (RTDB) dengan indeks eksplisit di bawah `whatsapp/`
- **Cache, Lock & Scheduler:** Redis (`ioredis`) & BullMQ (`src/queues/subscriptionScheduler.ts`)
- **Payment Gateway:** Midtrans Snap & Core API (`src/services/midtransService.ts`)
- **Billing & PDF:** `src/services/subscriptionService.ts` & `src/services/invoicePdfService.ts` (`pdfkit`)
- **Frontend:** Dashboard HTML/CSS/JS (`src/public/*.html` & `src/public/assets/layout.js`)

---

## 1. Tujuan & Masukan Arsitektur (Best Practices)

Selain kebutuhan dasar (*dikelola Super Admin, mendukung nominal & persentase, memotong tagihan langganan*), berikut masukan penting agar sistem voucher aman dari penyalahgunaan (*abuse*), akurat secara finansial, dan mulus dengan Midtrans:

1. **Batas Maksimal Diskon (`max_discount_amount`) untuk Voucher Persentase:**
   - Voucher tipe `percentage` (misal `50%`) **wajib** mendukung batas maksimal potongan dalam Rupiah (misal maks `Rp50.000`). Tanpa ini, pembelian `qty` besar (misal 12 bulan / tahunan) berisiko menggerus margin secara tidak terkontrol.
2. **Mekanisme Reservasi Kuota (`reserved` → `redeemed` / `released`):**
   - *Masalah umum:* Jika kuota hanya dikurangi saat lunas, banyak user bisa memakai voucher kuota terbatas secara bersamaan sebelum ada yang membayar (*race condition*). Jika dikurangi permanen saat checkout, user yang batal/kadaluarsa akan menghanguskan kuota.
   - *Solusi:* Gunakan **Redis Distributed Lock** (`tsi:lock:voucher:{id}`) saat menerbitkan invoice. Catatan penggunaan dibuat berstatus `reserved` (`reserved_count + 1`).
     - Saat invoice **lunas (`paid`)** → status menjadi `redeemed` (`redeemed_count + 1`, `reserved_count - 1`).
     - Saat invoice **dibatalkan / gagal / kadaluarsa (`cancelled` / `failed` / `expired`)** → status menjadi `released` (`reserved_count - 1`), sehingga kuota otomatis kembali tersedia (termasuk saat auto-expire oleh `subscriptionScheduler.ts`).
3. **Aturan Kelayakan (Eligibility Rules) yang Fleksibel:**
   - **Minimal Transaksi (`min_transaction_amount`):** Potongan hanya berlaku jika subtotal ≥ nilai minimal.
   - **Filter Paket (`applicable_tarif_ids`):** Kosong/`null` = berlaku untuk semua paket `IDR`; jika diisi = hanya untuk paket tertentu (misal khusus paket Pro/Enterprise).
   - **Filter Jenis Tagihan (`applicable_invoice_types`):** Bisa dibatasi khusus langganan baru (`['initial']`), khusus perpanjangan (`['renewal']`), atau keduanya (`['initial', 'renewal']`). Voucher **tidak berlaku** pada mode `use_trial: true`.
   - **Voucher Privat / Khusus User (`allowed_user_ids`):** Opsional untuk kompensasi pelanggan tertentu atau promo VIP.
   - **Visibilitas (`is_public`):** Membedakan voucher promo umum (bisa ditampilkan sebagai rekomendasi di modal checkout) vs voucher rahasia/kode khusus (hanya bisa dipakai jika user mengetik kodenya).
4. **Kontrol Anti-Abuse & Keamanan:**
   - **1 Voucher per Invoice (No Stacking):** Mencegah penggabungan banyak voucher dalam satu tagihan agar audit keuangan sederhana dan transparan.
   - **Batas Pakai Global & Per User:** `max_total_uses` (kuota keseluruhan, `null` = unlimited) dan `max_uses_per_user` (default `1`).
   - **Rate Limiting Validasi Kode:** Endpoint `POST /api/vouchers/validate` dibatasi via Redis (misal maks 20 percobaan/menit per user) untuk mencegah *brute-force* tebak kode.
   - **Kalkulasi 100% Server-Side:** Client hanya mengirim `voucher_code`; server selalu memvalidasi ulang semua syarat dan menghitung `discount_amount` serta `total_amount` di backend.
5. **Snapshot & Immutability Keuangan:**
   - Setiap invoice menyimpan `voucher_snapshot` (kode, nama, tipe, nilai, nominal potongan). Jika Super Admin mengedit atau menonaktifkan voucher setelah invoice terbit, nominal invoice lama **tidak berubah**.
   - **Proteksi Hapus Voucher:** Voucher yang sudah pernah direservasi/dipakai **tidak boleh dihapus permanen** (`409 Conflict`). Super Admin cukup menonaktifkan (`is_active = false`) agar riwayat audit dan PDF invoice tetap utuh.
6. **Penanganan Khusus Midtrans & Diskon 100%:**
   - **Sinkronisasi `item_details` Midtrans:** Midtrans mensyaratkan `gross_amount === sum(item_details.price × quantity)`. Saat ada diskon (`discount_amount > 0`), `midtransService.ts` (baik Snap maupun Core API) wajib menambahkan baris item diskon bernilai negatif:
     ```json
     {
       "id": "VOUCHER-HEMAT50",
       "name": "Diskon Voucher HEMAT50",
       "price": -50000,
       "quantity": 1
     }
     ```
   - **Kasus Diskon 100% (`total_amount === 0`):** Jika potongan voucher membuat total tagihan menjadi `Rp0`, sistem **tidak memanggil Midtrans** — invoice langsung berstatus `paid`, penggunaan voucher langsung `redeemed`, dan langganan langsung aktif/diperpanjang otomatis (selaras dengan alur paket gratis yang sudah ada).

---

## 2. Alur Proses End-to-End

### 2.1. Alur Checkout / Perpanjangan dengan Voucher

```mermaid
sequenceDiagram
    actor User
    participant UI as Dashboard (/subscriptions & /billing)
    participant API as Express Backend
    participant Redis as Redis (Rate Limit & Lock)
    participant DB as Firebase RTDB
    participant MT as Midtrans (Snap / Core API)

    User->>UI: 1. Pilih Paket, Qty & masukkan Kode Voucher
    UI->>API: 2. POST /api/vouchers/validate (preview diskon)
    API->>Redis: Cek rate-limit validasi
    API->>DB: Cek kode, aktif, periode, kuota, syarat tarif & min transaksi
    API-->>UI: Return valid + estimasi discount_amount & total_amount
    UI-->>User: 3. Tampilkan rincian Subtotal - Diskon = Total Akhir

    User->>UI: 4. Klik "Buat Langganan / Perpanjang"
    UI->>API: POST /api/subscriptions (atau /:id/renew) + voucher_code
    API->>Redis: Acquire lock tsi:lock:voucher:{voucher_id}
    API->>DB: Validasi ulang voucher + cek (reserved_count + redeemed_count < max_total_uses)
    API->>DB: Reservasi kuota (reserved_count + 1, buat voucher_usage status='reserved')
    API->>Redis: Release lock voucher

    alt total_amount === 0 (Diskon 100%)
        API->>DB: Invoice -> paid, voucher_usage -> redeemed, aktifkan subscription
        API-->>UI: 201 Created (langsung aktif, provider: 'free')
    else total_amount > 0
        API->>MT: Buat transaksi (item paket + item negatif diskon)
        alt Gagal panggil Midtrans
            API->>DB: Rollback -> release voucher_usage & batalkan invoice
        else Berhasil
            API->>DB: Simpan invoice + voucher_snapshot + snap_token
            API-->>UI: 201 Created (lanjut pembayaran Midtrans)
        end
    end
```

### 2.2. Siklus Hidup Penggunaan Voucher (`voucher_usages`)

```mermaid
stateDiagram-v2
    [*] --> reserved : Invoice terbit dengan voucher_code
    reserved --> redeemed : Invoice lunas (Webhook / Sync / Diskon 100%)
    reserved --> released : Invoice dibatalkan user / replace_pending_invoice
    reserved --> released : Invoice gagal (cancel/deny) atau expired (Webhook / Scheduler)
    redeemed --> [*]
    released --> [*]
```

---

## 3. Desain Struktur Data (Firebase Realtime Database)

### 3.1. Node `vouchers` (`whatsapp/vouchers/{voucher_id}`)

| Field | Tipe Data | Wajib | Keterangan |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Ya (Auto) | Primary key unik `vch_<16-hex>` (contoh: `vch_9a1b2c3d4e5f6789`). |
| `code` | `string` | Ya (Unik) | Kode voucher uppercase (`A-Z`, `0-9`, `-`, `_`, panjang 3–32), misal `HEMAT50`, `NEWUSER2026`. |
| `name` | `string` | Ya | Nama kampanye/promo (2–120 karakter), misal `"Promo Akhir Tahun 50%"`. |
| `description` | `string \| null` | Tidak | Deskripsi syarat & ketentuan singkat (maks 500 karakter). |
| `discount_type` | `'fixed' \| 'percentage'` | Ya | Jenis potongan: nominal Rupiah (`fixed`) atau persentase (`percentage`). |
| `discount_value` | `number` | Ya | Jika `fixed`: integer Rupiah (`>= 1000` atau `>= 1`). Jika `percentage`: angka `1–100` (maks 2 desimal). |
| `max_discount_amount` | `number \| null` | Tidak | Batas maksimal potongan (IDR integer). Berlaku untuk `percentage` (`null` = tanpa batas). |
| `min_transaction_amount` | `number` | Ya | Minimal `subtotal` sebelum diskon (IDR integer, default `0`). |
| `applicable_tarif_ids` | `string[] \| null` | Tidak | Daftar `tarif_id` yang diizinkan (`null` atau `[]` = semua tarif aktif `IDR`). |
| `applicable_invoice_types` | `('initial' \| 'renewal')[]` | Ya | Jenis tagihan yang didukung. Default `['initial', 'renewal']`. |
| `allowed_user_ids` | `string[] \| null` | Tidak | Daftar `user_id` khusus jika voucher bersifat privat (`null` = semua user). |
| `max_total_uses` | `number \| null` | Tidak | Kuota pemakaian global (`null` = tidak terbatas). |
| `max_uses_per_user` | `number` | Ya | Batas pemakaian per user (integer `>= 1`, default `1`). |
| `reserved_count` | `number` | Ya (Auto) | Jumlah pemakaian sedang direservasi oleh invoice `unpaid`/`pending`. Default `0`. |
| `redeemed_count` | `number` | Ya (Auto) | Jumlah pemakaian sukses (`paid`). Default `0`. |
| `total_discount_given` | `number` | Ya (Auto) | Akumulasi total Rupiah diskon dari invoice `paid` (untuk KPI & laporan). Default `0`. |
| `valid_from` | `string` | Ya | ISO-8601 UTC waktu mulai berlaku. |
| `valid_until` | `string \| null` | Tidak | ISO-8601 UTC waktu berakhir (`null` = tidak kadaluarsa). |
| `is_public` | `boolean` | Ya | `true` = tampil di daftar rekomendasi promo saat checkout; `false` = kode rahasia. Default `false`. |
| `is_active` | `boolean` | Ya | Toggle aktif/nonaktif oleh Super Admin. Default `true`. |
| `created_by` | `string` | Ya | `user_id` Super Admin pembuat voucher. |
| `created_at` | `string` | Ya (Auto) | Timestamp ISO-8601 UTC. |
| `updated_at` | `string` | Ya (Auto) | Timestamp ISO-8601 UTC. |

### 3.2. Node `voucher_usages` (`whatsapp/voucherUsages/{usage_id}`)

| Field | Tipe Data | Wajib | Keterangan |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Ya (Auto) | Primary key unik `vus_<16-hex>`. |
| `voucher_id` | `string` | Ya | Referensi ke `vouchers.id`. |
| `voucher_code` | `string` | Ya | Snapshot kode voucher saat digunakan. |
| `user_id` | `string` | Ya | User yang menggunakan voucher. |
| `subscription_id` | `string` | Ya | Referensi ke `subscriptions.id`. |
| `invoice_id` | `string` | Ya | Referensi ke `invoices.id`. |
| `invoice_number` | `string` | Ya | Nomor invoice (untuk tampilan log admin). |
| `invoice_type` | `'initial' \| 'renewal'` | Ya | Jenis tagihan. |
| `subtotal_amount` | `number` | Ya | Subtotal sebelum diskon. |
| `discount_amount` | `number` | Ya | Potongan final (IDR integer). |
| `final_amount` | `number` | Ya | Total tagihan setelah diskon (`subtotal - discount_amount`). |
| `status` | `'reserved' \| 'redeemed' \| 'released'` | Ya | Status reservasi/penggunaan kuota. |
| `reserved_at` | `string` | Ya | Waktu voucher diterapkan ke invoice. |
| `redeemed_at` | `string \| null` | Tidak | Waktu invoice lunas. |
| `released_at` | `string \| null` | Tidak | Waktu kuota dilepas (batal/expired/gagal). |
| `release_reason` | `string \| null` | Tidak | Alasan pelepasan (`'cancelled'`, `'expired'`, `'failed'`, `'midtrans_error'`, `'replaced'`). |

### 3.3. Penambahan Field pada `InvoiceRecord` (`whatsapp/invoices/{inv_id}`)

Tambahkan 3 field backward-compatible (opsional pada data lama, default `0` / `null`):

```ts
export interface InvoiceVoucherSnapshot {
  usage_id: string;
  voucher_id: string;
  code: string;
  name: string;
  discount_type: 'fixed' | 'percentage';
  discount_value: number;
  max_discount_amount: number | null;
  discount_amount: number;
}

// Tambahan di InvoiceRecord:
discount_amount: number;                 // Default 0
voucher_code: string | null;             // Default null (memudahkan filter/pencarian)
voucher_snapshot: InvoiceVoucherSnapshot | null;
```

> Rumus perhitungan invoice:
> - `subtotal = Math.round(unit_price * qty)`
> - `discount_amount = calculateVoucherDiscount(voucher, subtotal)` (integer, `0 <= discount_amount <= subtotal`)
> - `total_amount = Math.max(0, subtotal - discount_amount + tax_amount)`

### 3.4. Struktur Node & Indeks RTDB

```text
whatsapp/
├── vouchers/{voucher_id}                                   # Master voucher
├── voucherCodeIndex/{UPPERCASE_CODE}: voucher_id           # Lookup O(1) & jaminan kode unik
├── voucherUsages/{usage_id}                                # Log detail penggunaan voucher
├── voucherUsagesByVoucher/{voucher_id}/{usage_id}: true    # Index riwayat & proteksi hapus voucher
├── voucherUsagesByUser/{user_id}/{voucher_id}/{usage_id}: true # Index cek max_uses_per_user O(k)
└── invoiceVoucherUsage/{invoice_id}: usage_id              # Index lookup cepat saat webhook/expire/cancel
```

---

## 4. Aturan Perhitungan & Validasi Voucher

### 4.1. Rumus Perhitungan Diskon (`calculateVoucherDiscount`)

```ts
let rawDiscount = 0;
if (voucher.discount_type === 'fixed') {
  rawDiscount = Math.round(voucher.discount_value);
} else {
  // percentage
  rawDiscount = Math.floor((subtotal * voucher.discount_value) / 100);
  if (voucher.max_discount_amount !== null) {
    rawDiscount = Math.min(rawDiscount, Math.round(voucher.max_discount_amount));
  }
}
// Potongan tidak boleh melebihi subtotal & minimal 0
const discountAmount = Math.max(0, Math.min(subtotal, rawDiscount));
```

### 4.2. Urutan Validasi Voucher (`validateVoucherForCheckout`)

Semua pengecekan berikut dijalankan baik saat *preview* (`POST /api/vouchers/validate`) maupun saat *commit* checkout (di dalam Redis lock):

1. **Normalisasi Kode:** `code.trim().toUpperCase()`.
2. **Keberadaan & Status Aktif:** Voucher ada di `voucherCodeIndex` dan `is_active === true`.
3. **Masa Berlaku:** `now >= valid_from` dan (`valid_until === null` atau `now <= valid_until`).
4. **Jenis Tagihan:** Bukan `use_trial`, dan `applicable_invoice_types` mengandung `'initial'` atau `'renewal'` sesuai aksi user.
5. **Kelayakan Tarif & Mata Uang:** Tarif harus aktif dengan `unit === 'IDR'`, dan jika `applicable_tarif_ids` terisi, `tarif_id` harus termasuk di dalamnya.
6. **Kelayakan User:** Jika `allowed_user_ids` terisi, `actor.id` harus termasuk di dalamnya.
7. **Minimal Transaksi:** `subtotal >= voucher.min_transaction_amount`.
8. **Kuota Global:** Jika `max_total_uses !== null`, pastikan `(reserved_count + redeemed_count) < max_total_uses`.
9. **Kuota Per User:** Hitung entri pada `voucherUsagesByUser/{user_id}/{voucher_id}` yang berstatus `'reserved'` atau `'redeemed'`; pastikan jumlahnya `< voucher.max_uses_per_user`.

> **Pesan Error Ramah User:** Setiap kegagalan mengembalikan `400 Bad Request` atau `409 Conflict` dengan pesan spesifik dalam Bahasa Indonesia (contoh: *"Voucher hanya berlaku untuk minimal transaksi Rp100.000."*, *"Kuota voucher sudah habis."*, *"Anda sudah mencapai batas penggunaan voucher ini."*).

---

## 5. Hak Akses & Keamanan (RBAC)

Menggunakan middleware yang sudah ada di `src/services/dashboardAuth.ts` (`requireSuperAdminSession` dan `requireWriteRole`):

| Aksi / Endpoint | `super_admin` | `admin` | `operator` | `viewer` |
| :--- | :---: | :---: | :---: | :---: |
| Kelola Voucher (CRUD, Toggle Aktif, Generate Kode, Lihat Semua Riwayat & Statistik) | **Ya (Penuh)** | `403` | `403` | `403` |
| Lihat daftar voucher publik yang tersedia (`GET /api/vouchers/available`) | Ya | Ya | Ya | Ya (Read-Only) |
| Validasi / Preview kode voucher (`POST /api/vouchers/validate`) | Ya | Ya | Ya | `403` |
| Gunakan voucher saat buat/perpanjang langganan (`voucher_code`) | Ya | Ya | Ya | `403` |

---

## 6. Spesifikasi REST API

### 6.1. Endpoint Manajemen Voucher — Super Admin (`/api/vouchers`)

Semua endpoint manajemen di bawah ini dilindungi `apiKeyAuth` + `requireSuperAdminSession`:

| Method | Endpoint | Deskripsi |
| :---: | :--- | :--- |
| `GET` | `/api/vouchers` | Daftar semua voucher + ringkasan KPI (filter: `status`: `active\|inactive\|expired\|scheduled\|exhausted`, `discount_type`, `search`). |
| `GET` | `/api/vouchers/:id` | Detail 1 voucher + statistik pemakaian (`reserved_count`, `redeemed_count`, `total_discount_given`, rasio konversi). |
| `POST` | `/api/vouchers` | Buat voucher baru (mendukung `code` manual atau `auto_generate_code: true` dengan `code_prefix` opsional). |
| `PATCH` | `/api/vouchers/:id` | Edit voucher (deskripsi, kuota, masa berlaku, syarat, `is_active`, `is_public`). *Catatan: `code`, `discount_type`, dan `discount_value` dikunci jika voucher sudah pernah dipakai (`redeemed_count + reserved_count > 0`) untuk menjaga konsistensi audit.* |
| `DELETE` | `/api/vouchers/:id` | Hapus voucher **hanya jika belum pernah dipakai/direservasi**. Jika sudah pernah digunakan → `409 Conflict` (arahkan untuk menonaktifkan). |
| `GET` | `/api/vouchers/:id/usages` | Daftar riwayat penggunaan voucher (user, nomor invoice, nominal diskon, status `reserved/redeemed/released`, timestamp). |

**Payload `POST /api/vouchers` (Validasi Zod):**
```json
{
  "code": "HEMAT50",
  "name": "Promo Akhir Tahun 50%",
  "description": "Diskon 50% maksimal Rp50.000 untuk minimal transaksi Rp100.000.",
  "discount_type": "percentage",
  "discount_value": 50,
  "max_discount_amount": 50000,
  "min_transaction_amount": 100000,
  "applicable_tarif_ids": null,
  "applicable_invoice_types": ["initial", "renewal"],
  "allowed_user_ids": null,
  "max_total_uses": 100,
  "max_uses_per_user": 1,
  "valid_from": "2026-12-26T00:00:00.000Z",
  "valid_until": "2027-01-31T16:59:59.000Z",
  "is_public": true,
  "is_active": true
}
```

### 6.2. Endpoint Voucher — User Checkout (`/api/vouchers`)

| Method | Endpoint | Middleware | Deskripsi |
| :---: | :--- | :--- | :--- |
| `GET` | `/api/vouchers/available` | `apiKeyAuth` | Daftar voucher publik (`is_public: true`, `is_active: true`, masih dalam masa berlaku & kuota tersedia) yang cocok dengan `tarif_id`, `qty`, `invoice_type` opsional. |
| `POST` | `/api/vouchers/validate` | `apiKeyAuth`, `requireWriteRole` | Validasi kode voucher & hitung simulasi potongan (`subtotal`, `discount_amount`, `total_amount`) sebelum submit checkout. Dilengkapi Redis rate-limit. |

**Payload `POST /api/vouchers/validate`:**
```json
{
  "code": "HEMAT50",
  "tarif_id": "trf_1234567890abcdef",
  "qty": 3,
  "invoice_type": "initial"
}
```

**Respons `200 OK`:**
```json
{
  "success": true,
  "data": {
    "valid": true,
    "voucher": {
      "id": "vch_9a1b2c3d4e5f6789",
      "code": "HEMAT50",
      "name": "Promo Akhir Tahun 50%",
      "discount_type": "percentage",
      "discount_value": 50,
      "max_discount_amount": 50000
    },
    "pricing": {
      "unit_price": 100000,
      "qty": 3,
      "subtotal": 300000,
      "discount_amount": 50000,
      "total_amount": 250000,
      "currency": "IDR"
    }
  }
}
```

### 6.3. Pembaruan Endpoint Langganan yang Sudah Ada

Tambahkan field opsional `voucher_code?: string | null` pada:
- `POST /api/subscriptions` (`createSubscriptionSchema`)
- `POST /api/subscriptions/:id/renew` (`renewSubscriptionSchema`)

---

## 7. Integrasi dengan Layanan Existing

1. **`src/services/subscriptionService.ts`:**
   - `createSubscription` & `renewSubscription`: jika `voucher_code` diisi (dan bukan `use_trial`), panggil `reserveVoucherForInvoice(...)` sebelum membuat transaksi Midtrans. Jika panggilan Midtrans gagal, langsung panggil `releaseVoucherUsageByInvoice(invoiceId, 'midtrans_error')`.
   - `applyPaidInvoice` (dipicu webhook / `/sync` / diskon 100%): panggil `redeemVoucherUsageByInvoice(invoiceId)` secara idempoten.
   - `cancelPendingSubscription`, `replace_pending_invoice`, dan webhook status `expire`/`cancel`/`deny`: panggil `releaseVoucherUsageByInvoice(invoiceId, reason)` secara idempoten.
   - `runSubscriptionMaintenance` (dipanggil `subscriptionScheduler.ts`): setiap invoice yang diubah menjadi `expired` juga memanggil `releaseVoucherUsageByInvoice(invoiceId, 'expired')`.
2. **`src/services/midtransService.ts`:**
   - Tambahkan parameter opsional `discount?: { code: string; amount: number }` pada `MidtransSnapCreateInput` dan `MidtransCoreChargeInput`.
   - Jika `discount && discount.amount > 0`, tambahkan item negatif ke `item_details` sehingga total `item_details` selalu sama persis dengan `gross_amount`.
3. **`src/services/invoicePdfService.ts`:**
   - Tambahkan baris **Diskon Voucher (`KODE`)** di tabel rincian biaya PDF invoice (jika `invoice.discount_amount > 0`), sejajar antara `Subtotal` dan `Total Tagihan`.

---

## 8. Rancangan UI / UX Dashboard

### 8.1. Halaman Baru Manajemen Voucher — Super Admin (`/vouchers` → `src/public/vouchers.html`)

Ditambahkan pada grup sidebar **Administrasi** di `src/public/assets/layout.js` (khusus `super_admin`, tepat di sebelah/atas **Settings Admin**):

1. **Summary Cards (KPI):**
   - Total Voucher Aktif
   - Total Klaim Berhasil (`redeemed_count`)
   - Sedang Direservasi (`reserved_count`)
   - Total Nilai Diskon Terserap (Rp)
2. **Filter & Kontrol:**
   - Pencarian kode / nama voucher.
   - Filter status (`Semua`, `Aktif`, `Terjadwal`, `Nonaktif`, `Kadaluarsa`, `Kuota Habis`) & tipe (`Semua`, `Nominal`, `Persentase`).
   - Tombol **`+ Buat Voucher Baru`**.
3. **Tabel Daftar Voucher:**
   - Kolom: Kode (dengan tombol copy cepat) + Nama, Jenis & Nilai Diskon (misal `50% (Maks Rp50.000)` atau `Rp25.000`), Syarat Ringkas (Min. transaksi / Paket / Tipe tagihan), Kuota (`redeemed / max` + badge reserved), Masa Berlaku, Badge Status, Aksi (`Toggle Aktif`, `Edit`, `Riwayat Pemakaian`, `Hapus` jika belum terpakai).
4. **Modal Buat / Edit Voucher:**
   - Input Kode + tombol **"Acak Kode"** (auto-generate alfanumerik mudah dibaca).
   - Pilihan Tipe Diskon (`Nominal (Rp)` / `Persentase (%)`) yang secara dinamis menampilkan input `Maksimal Potongan (Rp)` saat memilih Persentase.
   - Input Minimal Transaksi, Kuota Global (kosongkan = Unlimited), Batas per User, Periode Mulai & Berakhir, Checkbox Jenis Tagihan (`Baru` / `Perpanjangan`), Multi-select Paket Tarif (kosongkan = Semua Paket), Toggle `Tampilkan di Daftar Promo Checkout (Publik)` & `Status Aktif`.
5. **Modal / Drawer Riwayat Penggunaan Voucher:**
   - Menampilkan siapa saja yang memakai voucher, nomor invoice, nilai subtotal, potongan, total bayar, status (`Reserved`/`Redeemed`/`Released`), dan waktu transaksi.

### 8.2. Integrasi di Modal Checkout & Perpanjangan User (`subscriptions.html` & `subscription-detail.html`)

1. **Input Kode Voucher + Tombol "Terapkan":**
   - Diletakkan tepat di atas Ringkasan Pembayaran pada modal **Buat Langganan** dan modal **Perpanjang Langganan** (disembunyikan otomatis jika user memilih mode Trial).
   - Menampilkan pill/daftar singkat **"Promo Tersedia"** (dari `GET /api/vouchers/available`) yang bisa diklik 1x untuk langsung mengisi kode voucher.
2. **Ringkasan Harga Live:**
   - Menampilkan:
     - Subtotal (`Harga × Qty`)
     - Diskon Voucher (`HEMAT50`) `-Rp50.000` (badge hijau + tombol `×` untuk lepas voucher)
     - **Total Bayar** (jika `Rp0`, label tombol berubah menjadi **"Aktifkan Gratis dengan Voucher"**)
   - Jika user mengubah `tarif_id` atau `qty` setelah voucher diterapkan, UI otomatis memvalidasi ulang voucher agar estimasi diskon selalu akurat.
3. **Halaman Detail Invoice (`invoice-detail.html`) & Billing (`billing.html`):**
   - Menampilkan badge kode voucher & rincian potongan diskon pada detail tagihan serta tombol unduh PDF yang sudah memuat baris diskon.

---

## 9. Daftar File Baru & Modifikasi

| Status | Path File | Tanggung Jawab |
| :---: | :--- | :--- |
| **Baru** | `src/services/voucherService.ts` | CRUD voucher, normalisasi & generator kode, kalkulasi diskon, validasi syarat, Redis lock reservasi/redeem/release, riwayat & statistik, proteksi hapus. |
| **Baru** | `src/routes/voucherRoutes.ts` | Endpoint `/api/vouchers` (Super Admin CRUD + User `/available` & `/validate` dengan Zod & rate-limit). |
| **Baru** | `src/public/vouchers.html` | Halaman Dashboard Super Admin untuk manajemen voucher & log penggunaannya. |
| **Ubah** | `src/services/subscriptionService.ts` | Integrasi `voucher_code` pada create/renew, `voucher_snapshot` di `InvoiceRecord`, redeem saat lunas, release saat batal/gagal/expired, dukungan diskon 100%. |
| **Ubah** | `src/services/midtransService.ts` | Dukungan item diskon negatif pada `item_details` untuk Snap API & Core API. |
| **Ubah** | `src/services/invoicePdfService.ts` | Render baris diskon voucher pada dokumen PDF invoice. |
| **Ubah** | `src/routes/subscriptionRoutes.ts` | Tambah `voucher_code` pada Zod schema create & renew subscription. |
| **Ubah** | `src/routes/index.ts` & `src/server.ts` | Daftarkan `/api/vouchers` dan halaman statis `/vouchers`. |
| **Ubah** | `src/public/assets/layout.js` | Tambah menu sidebar **Manajemen Voucher** khusus `super_admin`. |
| **Ubah** | `src/public/subscriptions.html` & `subscription-detail.html` | Tambah input voucher, daftar promo tersedia, dan ringkasan diskon live pada modal checkout & renew. |
| **Ubah** | `src/public/invoice-detail.html` & `billing.html` | Tampilkan rincian potongan voucher pada detail invoice. |
| **Ubah** | `src/docs/swagger.ts` | Dokumentasi OpenAPI untuk schema `Voucher`, `VoucherUsage`, dan seluruh endpoint baru. |

---

## 10. Tahapan Implementasi (Roadmap)

1. **Tahap 1 — Core Voucher Service:** Buat `src/services/voucherService.ts` (CRUD, RTDB index, kalkulasi diskon, validasi, Redis lock reservasi/redeem/release, proteksi hapus).
2. **Tahap 2 — REST API & Swagger:** Buat `src/routes/voucherRoutes.ts`, daftarkan di `routes/index.ts`, dan perbarui `swagger.ts`.
3. **Tahap 3 — Integrasi Billing, Midtrans & PDF:** Perbarui `subscriptionService.ts`, `subscriptionRoutes.ts`, `midtransService.ts`, dan `invoicePdfService.ts`.
4. **Tahap 4 — Dashboard Super Admin:** Buat `src/public/vouchers.html`, daftarkan route `/vouchers` di `server.ts`, dan tambahkan menu di `layout.js`.
5. **Tahap 5 — Dashboard User Checkout & Invoice:** Perbarui `subscriptions.html`, `subscription-detail.html`, `invoice-detail.html`, dan `billing.html`.
6. **Tahap 6 — Build & Verifikasi End-to-End:** Jalankan `npm run build` dan uji seluruh skenario pada Bagian 11.

---

## 11. Rencana Pengujian (Test Plan)

| No | Skenario Uji | Aktor | Expected Result |
| :---: | :--- | :--- | :--- |
| 1 | CRUD Voucher (`POST`/`PATCH`/`DELETE /api/vouchers`) | `admin` / `operator` / `viewer` | `403 Forbidden` (hanya `super_admin` yang diizinkan). |
| 2 | Buat voucher `fixed` (Rp25.000) & `percentage` (50%, maks Rp50.000) | `super_admin` | `201 Created`, kode tersimpan uppercase unik di `voucherCodeIndex`. Duplikat kode ditolak `409 Conflict`. |
| 3 | Validasi voucher `percentage` 50% (maks Rp50.000) pada subtotal Rp300.000 | `operator` | `discount_amount = 50000`, `total_amount = 250000` (terpotong cap maksimal). |
| 4 | Validasi voucher gagal (expired, nonaktif, belum memenuhi `min_transaction_amount`, tarif tidak cocok, tipe `renewal` pada voucher `initial` only) | `operator` | `400 Bad Request` dengan pesan alasan yang spesifik. |
| 5 | Checkout dengan voucher kuota 1 oleh 2 user secara bersamaan (*concurrency*) | 2 `operator` | Hanya 1 yang berhasil reservasi (`201`), user kedua ditolak `409 Conflict` (*"Kuota voucher sudah habis"*). |
| 6 | Transaksi Midtrans (Snap & Core API QRIS/VA) dengan voucher | `operator` | `gross_amount === subtotal - discount_amount` dan `item_details` memuat item negatif voucher tanpa error validasi Midtrans. |
| 7 | Invoice lunas via webhook Midtrans / `/sync` | Midtrans | `voucher_usage` berubah `reserved` → `redeemed`, `redeemed_count + 1`, `reserved_count - 1`, `total_discount_given` bertambah. |
| 8 | Invoice dibatalkan (`cancel`) / diganti (`replace_pending_invoice`) / kadaluarsa (`scheduler`) | `operator` / BullMQ | `voucher_usage` berubah `reserved` → `released`, `reserved_count - 1`, kuota langsung dapat dipakai lagi. |
| 9 | Voucher diskon 100% (atau nominal ≥ subtotal) sehingga `total_amount === 0` | `operator` | Tanpa panggil Midtrans; invoice langsung `paid`, voucher langsung `redeemed`, langganan langsung `active`. |
| 10 | User mencoba memakai voucher yang sama melebihi `max_uses_per_user` | `operator` | Ditolak `400/409` (*"Batas penggunaan voucher per akun telah tercapai"*). |
| 11 | `DELETE /api/vouchers/:id` untuk voucher yang sudah pernah dipakai | `super_admin` | `409 Conflict` dengan arahan menonaktifkan (`is_active = false`). |
| 12 | Unduh PDF invoice yang menggunakan voucher | `operator` | PDF menampilkan baris `Subtotal`, `Diskon Voucher (KODE)`, dan `Total Tagihan` dengan akurat. |
