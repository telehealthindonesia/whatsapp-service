# Perencanaan Fitur Manajemen Langganan User (`subscriptions` & `invoices`) + Midtrans

Dokumen ini merupakan spesifikasi perencanaan final untuk pengembangan fitur **Manajemen Langganan oleh User** terintegrasi dengan **Payment Gateway Midtrans (Snap API)** dan **Notifikasi WhatsApp Otomatis** pada layanan **TSI WhatsApp Gateway Service**.

Perencanaan ini disesuaikan langsung dengan arsitektur codebase saat ini:
- **Backend:** TypeScript, Express 5, Zod, Pino Logger
- **Database:** Firebase Realtime Database (RTDB)
- **Cache, Lock & Scheduler:** Redis (`ioredis`) & BullMQ
- **Frontend:** Dashboard HTML/CSS/JS (`src/public/*.html` & `src/public/assets/layout.js`)
- **Master Harga:** Sudah tersedia pada `tarif_apps` (`src/services/tarifService.ts`, `/tarif`)

---

## 1. Tujuan & Aturan Bisnis Utama

1. **Katalog Harga Read-Only untuk User:** User non-`super_admin` hanya dapat melihat daftar tarif aktif (`/tarif`) dan langsung memilih paket untuk membuat langganan (tidak bisa menambah/mengubah/menghapus harga).
2. **Manajemen "Langganan Saya":** User dapat melihat daftar langganan miliknya sendiri, status aktif/kadaluarsa, masa berlaku (`start_periode` – `end_periode`), serta riwayat seluruh invoice pada tiap langganan.
3. **Makna `qty` (Ditetapkan):** `qty` adalah **jumlah periode penagihan** (integer `1–36`):
   - Paket `monthly` dengan `qty = 3` → masa aktif **3 bulan**, total = `price × 3`.
   - Paket `yearly` dengan `qty = 2` → masa aktif **2 tahun**, total = `price × 2`.
4. **Validasi Mata Uang Midtrans (`IDR` Only):** Karena `tarif_apps` mendukung multi-mata uang (`IDR`, `USD`, `EUR`, dll.) sementara Midtrans hanya memproses `IDR` (bilangan bulat tanpa desimal), checkout Midtrans **hanya mengizinkan tarif aktif dengan `unit === 'IDR'`**. Tarif non-IDR tetap tampil di katalog dengan tombol CTA *"Hubungi Admin"*.
5. **Relasi 1-to-Many (1 Langganan : Banyak Invoice) + Kebijakan Single Active Invoice:**
   - Satu langganan dapat memiliki banyak invoice sepanjang siklus hidupnya (invoice awal, invoice pengganti saat kadaluarsa/gagal, dan invoice perpanjangan).
   - Untuk mencegah *spam invoice*, setiap langganan **maksimal memiliki 1 invoice aktif (`unpaid`/`pending`)** pada satu waktu. Jika user ingin mengganti `qty`/paket sebelum membayar, sistem membatalkan invoice lama terlebih dahulu (`replace_pending_invoice: true`).
6. **Aktivasi & Perpanjangan Otomatis:** Saat Midtrans mengirim konfirmasi lunas (`settlement`/`capture+accept`) atau terdeteksi lunas via tombol **"Cek Status"**, invoice berubah menjadi `paid` dan langganan **otomatis aktif** (atau memperpanjang `end_periode` tanpa menghanguskan sisa hari).
7. **Notifikasi WhatsApp Otomatis:** Sistem mengirim notifikasi WA (opsional ke nomor `notify_phone` yang diisi user) saat invoice terbit, pembayaran berhasil & langganan aktif, serta pengingat otomatis **H-7, H-3, dan H-1** sebelum `end_periode` habis.

---

## 2. Alur Proses End-to-End

### 2.1. Alur Buat Langganan & Bayar via Midtrans

```mermaid
sequenceDiagram
    actor User
    participant UI as Dashboard (/tarif & /subscriptions)
    participant API as Express Backend
    participant Redis as Redis (Lock)
    participant DB as Firebase RTDB
    participant MT as Midtrans Snap API
    participant WA as WA Notification Queue

    User->>UI: 1. Buka /tarif (read-only) & klik "Pilih Paket"
    UI->>User: 2. Modal Buat Langganan: Nama, Tarif (IDR), Qty, No WA Notifikasi (opsional)
    User->>UI: 3. Klik "Buat Langganan & Bayar"
    UI->>API: POST /api/subscriptions
    API->>DB: Validasi tarif aktif + unit === 'IDR' & hitung total di server
    API->>DB: Simpan subscriptions (pending_payment) & invoices (unpaid)
    API->>MT: POST /snap/v1/transactions (order_id, gross_amount, expiry)
    MT-->>API: snap_token & redirect_url
    API->>DB: Simpan snap_token & update last_invoice_id
    API-->>WA: (Best-effort) Kirim WA detail invoice terbit
    API-->>UI: Return subscription + invoice + snap_token
    UI->>User: 4. Buka Popup Midtrans Snap (VA / QRIS / E-Wallet / Kartu)
    User->>MT: 5. Selesaikan pembayaran
    MT->>API: 6. POST /api/webhooks/midtrans
    API->>API: Verifikasi SHA-512 signature_key & gross_amount
    API->>Redis: Acquire lock tsi:lock:invoice:{inv_id} (NX EX 30)
    API->>DB: Cek idempotency (invoice !== paid) -> update paid & aktifkan subscription
    API-->>WA: (Best-effort) Kirim WA konfirmasi lunas & masa aktif
    API-->>MT: 200 OK
    MT-->>UI: Callback onSuccess
    UI->>API: Refresh data (atau klik "Cek Status" -> POST /api/invoices/:id/sync)
    UI-->>User: 7. Tampilkan status AKTIF & periode berlaku
```

### 2.2. Alur Bayar Ulang & Perpanjangan (Renewal)

1. **Lanjutkan Pembayaran Invoice Aktif:**
   - Jika invoice masih `unpaid`/`pending` dan belum melewati `due_at`, tombol **"Bayar Sekarang"** langsung membuka ulang popup Midtrans menggunakan `snap_token` yang tersimpan (tanpa menerbitkan invoice baru).
2. **Ganti / Buat Invoice Baru (Invoice Expired / Gagal / Ubah Qty):**
   - Jika invoice terakhir sudah `expired`/`failed`/`cancelled`, user dapat klik **"Buat Invoice Baru"** pada langganan yang sama → terbit invoice baru → `last_invoice_id` diperbarui.
   - Jika invoice terakhir masih `unpaid`/`pending` dan user ingin mengubah `qty`/tarif, user memilih opsi **"Batalkan Tagihan Lama & Buat Baru"** (`replace_pending_invoice: true`) → invoice lama dibatalkan (termasuk cancel ke Midtrans API jika sudah `pending`), lalu invoice baru diterbitkan.
3. **Perpanjangan Langganan (`POST /api/subscriptions/:id/renew`):**
   - Tersedia pada langganan berstatus `active` maupun `expired`.
   - Saat invoice `renewal` lunas:
     - **Masih aktif (`end_periode > paidAt`):** `start_periode` tetap, `end_periode` ditambah dari `end_periode` lama → **sisa hari tidak hangus**.
     - **Sudah expired (`end_periode <= paidAt`):** `start_periode = paidAt`, `end_periode = addBillingPeriod(paidAt, billed, qty)`.

---

## 3. Desain Struktur Data (Firebase Realtime Database)

Mengikuti pola penyimpanan di `src/services/userService.ts` dan `src/services/tarifService.ts`, seluruh data disimpan di bawah prefix `whatsapp/` dengan indeks khusus agar tidak pernah melakukan *full scan*.

### 3.1. Tabel / Node `subscriptions` (`whatsapp/subscriptions/{id}`)

| Field | Tipe Data | Wajib | Keterangan |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Ya (Auto) | Primary key unik `sub_<16-hex>` (contoh: `sub_8f1a2b3c4d5e6f70`). |
| `user_id` | `string` | Ya | Pemilik langganan (`usr_<16-hex>` atau `super_admin`). |
| `nama_langganan` | `string` | Ya | Nama/label langganan buatan user (2–120 karakter), misal `"WA Toko Utama"`. |
| `tarif_id` | `string` | Ya | Referensi ke `tarif_apps.id`. |
| `tarif_snapshot` | `TarifSnapshot` | Ya | Salinan `{ name, price, unit, billed, limits }` saat terakhir dibeli/diperpanjang. |
| `status` | `SubscriptionStatus` | Ya | `'pending_payment' \| 'active' \| 'expired' \| 'cancelled' \| 'suspended'`. |
| `start_periode` | `string \| null` | Tidak | ISO-8601 UTC mulai aktif (`null` sebelum pembayaran pertama lunas). |
| `end_periode` | `string \| null` | Tidak | ISO-8601 UTC berakhirnya masa aktif (`null` sebelum pembayaran pertama lunas). |
| `last_invoice_id` | `string \| null` | Tidak | ID invoice terbaru (`inv_<16-hex>`) milik langganan ini. |
| `notify_phone` | `string \| null` | Tidak | Nomor WhatsApp opsional (format `628xxx`) untuk notifikasi tagihan & pengingat expired. |
| `reminder_state` | `ReminderState` | Tidak | Penanda pengingat terkirim `{ period_end: string \| null, h7: boolean, h3: boolean, h1: boolean }` agar tidak mengirim duplikat. |
| `activated_at` | `string \| null` | Tidak | Timestamp ISO-8601 pertama kali langganan aktif. |
| `created_at` | `string` | Ya (Auto) | Timestamp ISO-8601 UTC saat dibuat. |
| `updated_at` | `string` | Ya (Auto) | Timestamp ISO-8601 UTC terakhir diperbarui. |

### 3.2. Tabel / Node `invoices` (`whatsapp/invoices/{id}`)

| Field | Tipe Data | Wajib | Keterangan |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Ya (Auto) | Primary key unik `inv_<16-hex>`. |
| `invoice_number` | `string` | Ya (Auto) | Nomor invoice unik & ramah manusia, misal `INV-20261226-99AABB` (dipakai sebagai `order_id` Midtrans). |
| `subscription_id` | `string` | Ya | Foreign key ke `subscriptions.id`. |
| `user_id` | `string` | Ya | Pemilik invoice (untuk otorisasi cepat). |
| `type` | `'initial' \| 'renewal'` | Ya | Jenis tagihan: aktivasi baru (`initial`) atau perpanjangan (`renewal`). |
| `tarif_id` | `string` | Ya | Referensi paket saat invoice diterbitkan. |
| `tarif_snapshot` | `TarifSnapshot` | Ya | Snapshot `{ name, price, unit, billed, limits }` saat invoice diterbitkan (harga terkunci). |
| `qty` | `number` | Ya | Jumlah periode (`integer`, min `1`, maks `36`). |
| `unit_price` | `number` | Ya | Harga satuan dari `tarif_apps.price` (diambil dari server). |
| `subtotal` | `number` | Ya | `Math.round(unit_price * qty)`. |
| `tax_amount` | `number` | Ya | Default `0` (siap untuk ekspansi pajak). |
| `total_amount` | `number` | Ya | Total final integer IDR yang dikirim ke Midtrans (`gross_amount`). |
| `currency` | `string` | Ya | `'IDR'`. |
| `status` | `InvoiceStatus` | Ya | `'unpaid' \| 'pending' \| 'paid' \| 'expired' \| 'failed' \| 'cancelled' \| 'refunded'`. |
| `applied_start_periode` | `string \| null` | Tidak | Periode mulai yang diterapkan saat lunas (jejak audit). |
| `applied_end_periode` | `string \| null` | Tidak | Periode berakhir yang diterapkan saat lunas (jejak audit). |
| `midtrans` | `MidtransPaymentInfo \| null` | Tidak | `{ order_id, snap_token, snap_redirect_url, transaction_id, payment_type, transaction_status, fraud_status, settlement_time, last_webhook_at }`. |
| `issued_at` | `string` | Ya | Waktu invoice diterbitkan. |
| `due_at` | `string` | Ya | Batas waktu bayar (`issued_at + INVOICE_EXPIRY_HOURS`, default 24 jam). |
| `paid_at` | `string \| null` | Tidak | Waktu lunas (`settlement_time` / waktu konfirmasi). |
| `created_at` | `string` | Ya | Timestamp ISO-8601 UTC. |
| `updated_at` | `string` | Ya | Timestamp ISO-8601 UTC. |

### 3.3. Struktur Node & Indeks RTDB

```text
whatsapp/
├── tarif_apps/{tarif_id}                       # Master tarif (sudah ada)
├── subscriptions/{sub_id}                      # Data utama langganan
├── userSubscriptions/{user_id}/{sub_id}: true  # Index langganan per user
├── tarifSubscriptions/{tarif_id}/{sub_id}: true# Index proteksi hapus tarif (O(1) check)
├── invoices/{inv_id}                           # Data utama invoice
├── subscriptionInvoices/{sub_id}/{inv_id}: true# Index semua invoice milik 1 langganan
├── userInvoices/{user_id}/{inv_id}: true       # Index semua invoice milik 1 user
├── invoiceOrderIdIndex/{order_id}: inv_id      # Index lookup cepat webhook Midtrans
└── paymentEvents/{event_id}                    # Log audit mentah webhook Midtrans
```

> **Proteksi Hapus Tarif (`tarifService.ts`):** Dengan adanya indeks `whatsapp/tarifSubscriptions/{tarif_id}`, fungsi `deleteTarif(id)` cukup mengecek apakah node tersebut memiliki anak. Jika ya, penghapusan ditolak dengan `409 Conflict` (*"Tarif sudah digunakan oleh langganan. Nonaktifkan tarif (is_active = false) sebagai gantinya."*).

---

## 4. Hak Akses & Keamanan (RBAC & Midtrans Security)

### 4.1. Matriks Hak Akses

Selaras dengan `requireWriteRole` di `src/services/dashboardAuth.ts`, role `viewer` bersifat **read-only** penuh:

| Aksi / Endpoint | `super_admin` | `admin` | `operator` | `viewer` | Midtrans Server |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Lihat daftar harga (`/tarif`, `GET /api/tarif`) | Kelola Penuh | Read-Only | Read-Only | Read-Only | - |
| Lihat **Langganan Saya** (`GET /api/subscriptions`) | Milik sendiri + `?scope=all` | Milik sendiri + `?scope=all` (read-only) | Milik sendiri | Milik sendiri | - |
| Lihat detail & riwayat invoice sendiri | Ya | Ya | Ya | Ya | - |
| Buat langganan, ubah nama, perpanjang, batal (`POST`/`PATCH`) | Ya | Ya | Ya | **`403`** | - |
| Bayar & cek status invoice (`POST /pay`, `POST /sync`) | Ya | Ya | Ya | **`403`** | - |
| Akses langganan/invoice milik user lain | Ya | Read-Only | `403/404` | `403/404` | - |
| Webhook pembayaran (`POST /api/webhooks/midtrans`) | - | - | - | - | **Ya (Signature Verified)** |

### 4.2. Lapisan Keamanan Wajib

1. **Kalkulasi Harga 100% Server-Side:** Client tidak boleh mengirim harga atau total; server selalu membaca `tarif_apps.price` dan menghitung `total_amount = Math.round(price * qty)`.
2. **Verifikasi Signature Midtrans (`SHA-512`):**
   - Formula resmi: `SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`.
   - Perbandingan hash wajib memakai `crypto.timingSafeEqual`.
   - Validasi `Math.round(Number(gross_amount)) === invoice.total_amount`.
3. **Idempotency & Distributed Lock (Redis):**
   - Setiap pemrosesan webhook maupun `/sync` mengambil lock Redis `SET tsi:lock:invoice:{inv_id} 1 NX EX 30` (dengan fallback in-memory `Set` jika Redis sedang tidak tersedia).
   - Jika `invoice.status === 'paid'`, proses langsung keluar dengan `200 OK` tanpa mengubah `start_periode`/`end_periode` lagi.
   - Setiap event webhook dicatat ke `whatsapp/paymentEvents/{event_id}` untuk jejak audit.
4. **Pembaruan Header `Content-Security-Policy` di `src/server.ts`:**
   - Tambahkan origin Midtrans Snap secara dinamis berdasarkan `config.midtrans.isProduction`:
     - Sandbox: `https://app.sandbox.midtrans.com` dan `https://api.sandbox.midtrans.com`
     - Production: `https://app.midtrans.com` dan `https://api.midtrans.com`
   - Dimasukkan ke direktif `script-src`, `frame-src`, dan `connect-src` pada `src/server.ts`.
5. **Proteksi XSS:** Seluruh input teks (`nama_langganan`, `invoice_number`, nama tarif) wajib melalui `escapeHtml` sebelum dirender ke DOM.

---

## 5. Spesifikasi REST API

### 5.1. Endpoint Langganan (`/api/subscriptions`)

| Method | Endpoint | Middleware | Deskripsi |
| :---: | :--- | :--- | :--- |
| `GET` | `/api/subscriptions` | `apiKeyAuth` | Daftar langganan milik user login (query: `status`, `search`; `super_admin`/`admin` mendukung `scope=all`). Menyertakan ringkasan `last_invoice`. |
| `GET` | `/api/subscriptions/:id` | `apiKeyAuth` | Detail 1 langganan + daftar seluruh `invoices[]` (urut terbaru di atas). |
| `POST` | `/api/subscriptions` | `apiKeyAuth`, `requireWriteRole` | Buat langganan baru + invoice awal (`initial`) + Snap Midtrans (atau langsung aktif jika `price === 0`). |
| `PATCH` | `/api/subscriptions/:id` | `apiKeyAuth`, `requireWriteRole` | Ubah `nama_langganan` dan/atau `notify_phone` milik sendiri. |
| `POST` | `/api/subscriptions/:id/renew` | `apiKeyAuth`, `requireWriteRole` | Terbitkan invoice perpanjangan (`renewal`) atau buat ulang invoice jika invoice terakhir expired/gagal. Mendukung `replace_pending_invoice: boolean`. |
| `POST` | `/api/subscriptions/:id/cancel` | `apiKeyAuth`, `requireWriteRole` | Batalkan langganan yang masih `pending_payment` beserta invoice `unpaid`/`pending`-nya. |

**Payload `POST /api/subscriptions` (Validasi Zod):**
```json
{
  "nama_langganan": "WA Notifikasi Toko Utama",
  "tarif_id": "trf_1234567890abcdef",
  "qty": 3,
  "notify_phone": "6281234567890"
}
```
- `nama_langganan`: `string`, trim, min 2, max 120.
- `tarif_id`: `string`, regex `/^trf_[a-f0-9]{16}$/`.
- `qty`: `number`, integer, min 1, max 36.
- `notify_phone`: `string | null`, opsional, dinormalisasi ke digit internasional (`628...`).

**Payload `POST /api/subscriptions/:id/renew`:**
```json
{
  "tarif_id": "trf_1234567890abcdef",
  "qty": 1,
  "replace_pending_invoice": false
}
```
- Jika masih ada invoice `unpaid`/`pending` yang belum kadaluarsa dan `replace_pending_invoice !== true`, mengembalikan `409 Conflict` dengan `{ active_invoice_id, message }` agar UI langsung menawarkan tombol **"Lanjutkan Pembayaran"** atau **"Batalkan & Buat Baru"**.

### 5.2. Endpoint Invoice (`/api/invoices`)

| Method | Endpoint | Middleware | Deskripsi |
| :---: | :--- | :--- | :--- |
| `GET` | `/api/invoices` | `apiKeyAuth` | Daftar semua invoice milik user login (filter: `subscription_id`, `status`). |
| `GET` | `/api/invoices/:id` | `apiKeyAuth` | Detail 1 invoice lengkap (untuk modal detail & cetak struk). |
| `POST` | `/api/invoices/:id/pay` | `apiKeyAuth`, `requireWriteRole` | Mengembalikan `snap_token` & `client_key` untuk melanjutkan pembayaran invoice `unpaid`/`pending` yang belum melewati `due_at`. |
| `POST` | `/api/invoices/:id/sync` | `apiKeyAuth`, `requireWriteRole` | Menarik status transaksi terbaru dari Midtrans Core API (`GET /v2/{order_id}/status`) dengan cooldown 10 detik per invoice (Redis), lalu memicu aktivasi idempoten jika sudah lunas. |

### 5.3. Endpoint Webhook Midtrans (Publik, Sebelum `apiKeyAuth`)

| Method | Endpoint | Deskripsi |
| :---: | :--- | :--- |
| `POST` | `/api/webhooks/midtrans` | Menerima HTTP Notification dari Midtrans. Memverifikasi `signature_key` + `gross_amount`, memproses status dengan Redis lock idempoten, memperbarui invoice, dan mengaktifkan/memperpanjang langganan otomatis. |

---

## 6. Logika Status, Perhitungan Periode & Notifikasi

### 6.1. Mapping Status Midtrans → Invoice & Subscription

| `transaction_status` | `fraud_status` | Status Invoice | Aksi pada Subscription |
| :--- | :--- | :--- | :--- |
| `settlement` | `accept` / kosong | `paid` | **Aktivasi / Perpanjang otomatis** (`active`, update `start_periode` & `end_periode`, reset `reminder_state`) |
| `capture` | `accept` | `paid` | **Aktivasi / Perpanjang otomatis** |
| `capture` | `challenge` | `pending` | Tunggu review fraud |
| `pending` | - | `pending` | Simpan info metode bayar; belum aktif |
| `expire` | - | `expired` | Status langganan tetap (tidak diaktifkan) |
| `cancel` / `deny` | - | `failed` | Status langganan tetap |
| `refund` / `partial_refund` | - | `refunded` | Catat audit log & warning untuk review admin |

### 6.2. Perhitungan `start_periode` & `end_periode`

- `addBillingPeriod(baseDate, billed, qty)`:
  - `monthly`: tambah `qty` bulan kalender secara aman (penanganan akhir bulan, misal 31 Jan + 1 bulan → 28/29 Feb).
  - `yearly`: tambah `qty` tahun kalender.
- **Aktivasi Baru (`type === 'initial'`) atau Perpanjangan setelah Expired (`end_periode <= paidAt`):**
  - `start_periode = paidAt`
  - `end_periode = addBillingPeriod(paidAt, billed, qty)`
- **Perpanjangan saat Masih Aktif (`type === 'renewal'` dan `end_periode > paidAt`):**
  - `start_periode` tetap
  - `end_periode = addBillingPeriod(existing.end_periode, billed, qty)`
- **Paket Gratis (`total_amount === 0`):**
  - Tidak memanggil Midtrans; invoice langsung berstatus `paid` dan langganan langsung aktif otomatis.

### 6.3. Scheduler Otomatis (`src/queues/subscriptionScheduler.ts`)

Berjalan periodik via BullMQ (mengikuti pola `src/queues/reportScheduler.ts`), default setiap 1 jam (`0 * * * *`):
1. **Auto-Expire Invoice:** Ubah invoice `unpaid`/`pending` dengan `due_at < now` menjadi `expired`.
2. **Auto-Expire Subscription:** Ubah langganan `active` dengan `end_periode < now` menjadi `expired`.
3. **Pengingat WhatsApp (H-7, H-3, H-1):** Untuk langganan `active` yang memiliki `notify_phone`, kirim pengingat WA otomatis via `messageQueue` (menggunakan sesi `SUBSCRIPTION_NOTIFY_SESSION_USER_ID` jika aktif) dan tandai `reminder_state.h7 / h3 / h1 = true` agar hanya terkirim sekali per siklus.

---

## 7. Konfigurasi Environment (`.env`)

Tambahkan di `src/config/env.ts` dan `.env.example`:

```env
# Midtrans Payment Gateway
MIDTRANS_IS_PRODUCTION=false
MIDTRANS_SERVER_KEY=SB-Mid-server-xxxxxxxxxxxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxxxxxxxxxxx
MIDTRANS_MERCHANT_ID=Gxxxxxxxxx
INVOICE_EXPIRY_HOURS=24
APP_BASE_URL=http://localhost:3500

# Notifikasi WA Otomatis Langganan (opsional, ID user pemilik sesi WA pengirim, misal super_admin)
SUBSCRIPTION_NOTIFY_SESSION_USER_ID=super_admin
```

> Menggunakan `axios` yang sudah terpasang di `package.json` untuk komunikasi ke Midtrans Snap & Core API (tanpa dependensi eksternal tambahan).

---

## 8. Rancangan UI / UX Dashboard

### 8.1. Pembaruan Halaman `/tarif` (`src/public/tarif.html`)

- User non-`super_admin` tetap *read-only*.
- Kartu tarif aktif dengan `unit === 'IDR'` menampilkan tombol **"Berlangganan →"** yang mengarah ke `/subscriptions?tarif_id=<id>` (khusus role selain `viewer`; untuk `viewer` tombol checkout disembunyikan/disabled dengan tooltip read-only).
- Kartu tarif non-IDR tetap menggunakan fallback CTA **"Hubungi Admin"** via WA.

### 8.2. Halaman Baru `/subscriptions` (`src/public/subscriptions.html`)

Ditambahkan ke sidebar (`src/public/assets/layout.js`) dengan label **Langganan Saya** tepat di bawah/sebelah **Tarif Langganan**.

1. **Summary Cards (KPI):**
   - Langganan Aktif
   - Menunggu Pembayaran
   - Total Tagihan Belum Dibayar (IDR)
   - Masa Berlaku Terdekat (Countdown hari tersisa)
2. **Filter & Kontrol:**
   - Pencarian berdasarkan `nama_langganan` / nama paket.
   - Filter status (`Semua`, `Aktif`, `Menunggu Pembayaran`, `Kadaluarsa`, `Dibatalkan`).
   - Khusus `super_admin` & `admin`: toggle tab **"Langganan Saya"** vs **"Semua Pelanggan"** (read-only untuk milik user lain).
   - Tombol primer **`+ Buat Langganan Baru`** (disembunyikan untuk role `viewer`).
3. **Daftar Langganan Saya:**
   - Menampilkan: `nama_langganan`, Nama Paket & periode (`Bulanan`/`Tahunan`), Status Badge, Periode Aktif (`start_periode` – `end_periode` + badge sisa hari), Invoice Terakhir (`invoice_number` + status), serta tombol aksi kontekstual:
     - **Bayar Sekarang** (jika ada invoice `unpaid`/`pending` aktif → buka Snap Popup)
     - **Cek Status** (jika ada invoice `unpaid`/`pending` → panggil `/sync`)
     - **Perpanjang** (jika `active` / `expired`)
     - **Riwayat Invoice** (buka drawer/modal semua invoice milik langganan ini)
     - **Ubah Nama / No WA** (`PATCH`) & **Batalkan** (jika masih `pending_payment`)
4. **Modal Buat Langganan / Perpanjang:**
   - Input `nama_langganan`, pilihan Tarif Aktif (`IDR`), stepper `qty` (`1–36`), input opsional `notify_phone` (`628xxx`).
   - **Ringkasan Live:** Harga satuan × Qty = Total Tagihan (Rp), Durasi (misal *3 Bulan*), dan Estimasi Masa Berlaku.
   - Jika terdeteksi `409 Conflict` (ada invoice aktif), modal menampilkan pilihan langsung: **"Lanjutkan Pembayaran Lama"** atau **"Batalkan Lama & Terbitkan Baru"**.
5. **Drawer / Modal Riwayat Invoice:**
   - Daftar lengkap semua invoice per langganan: Nomor Invoice, Tipe (`Awal`/`Perpanjangan`), Qty, Total, Status, Metode Bayar, Tanggal Terbit & Lunas, tombol **Bayar**, **Cek Status**, dan **Cetak Struk** (`window.print()`).

---

## 9. Daftar File Baru & Modifikasi

| Status | Path File | Tanggung Jawab |
| :---: | :--- | :--- |
| **Baru** | `src/services/midtransService.ts` | Client Midtrans Snap & Core API (`axios`), verifikasi `SHA-512` signature, cancel transaksi, mapping status. |
| **Baru** | `src/services/subscriptionService.ts` | Logika bisnis `subscriptions` & `invoices`, single active invoice policy, Redis lock idempotency, perhitungan periode, indeks RTDB, trigger WA notifikasi. |
| **Baru** | `src/routes/subscriptionRoutes.ts` | Endpoint `/api/subscriptions` dengan Zod validation & RBAC (`requireWriteRole`). |
| **Baru** | `src/routes/invoiceRoutes.ts` | Endpoint `/api/invoices` (list, detail, pay, sync dengan cooldown). |
| **Baru** | `src/routes/midtransWebhookRoutes.ts` | Endpoint publik `POST /api/webhooks/midtrans`. |
| **Baru** | `src/queues/subscriptionScheduler.ts` | Repeatable BullMQ job untuk auto-expire invoice/langganan dan pengingat WA H-7/H-3/H-1. |
| **Baru** | `src/public/subscriptions.html` | Halaman Dashboard **Langganan Saya** + modal checkout + riwayat invoice + integrasi `snap.js`. |
| **Ubah** | `src/config/env.ts` & `.env.example` | Tambah konfigurasi `midtrans`, `invoiceExpiryHours`, `appBaseUrl`, `notifySessionUserId`. |
| **Ubah** | `src/server.ts` | Daftarkan `/api/webhooks/midtrans` sebelum `apiKeyAuth`, route `/subscriptions`, update CSP untuk Midtrans Snap, init `subscriptionScheduler`. |
| **Ubah** | `src/routes/index.ts` | Daftarkan `/subscriptions` dan `/invoices`. |
| **Ubah** | `src/services/tarifService.ts` | Proteksi `deleteTarif`: tolak (`409`) jika `whatsapp/tarifSubscriptions/{id}` masih memiliki referensi. |
| **Ubah** | `src/public/assets/layout.js` | Tambah menu sidebar **Langganan Saya**. |
| **Ubah** | `src/public/tarif.html` | Hubungkan tombol CTA paket `IDR` ke `/subscriptions?tarif_id=...` (non-`viewer`). |
| **Ubah** | `src/docs/swagger.ts` | Schema `Subscription`, `Invoice`, dan dokumentasi OpenAPI untuk semua endpoint baru. |

---

## 10. Tahapan Implementasi (Roadmap)

1. **Tahap 1 — Konfigurasi & Midtrans Service:** Update `env.ts` & `.env.example`, buat `midtransService.ts`.
2. **Tahap 2 — Subscription & Invoice Service + Proteksi Tarif:** Buat `subscriptionService.ts` dan tambahkan proteksi hapus di `tarifService.ts`.
3. **Tahap 3 — REST API, Webhook, CSP & Swagger:** Buat `subscriptionRoutes.ts`, `invoiceRoutes.ts`, `midtransWebhookRoutes.ts`; integrasikan di `server.ts`, `routes/index.ts`, dan `swagger.ts`.
4. **Tahap 4 — Scheduler Otomatis & Notifikasi WA:** Buat `subscriptionScheduler.ts` dan daftarkan di `server.ts`.
5. **Tahap 5 — Dashboard UI:** Buat `subscriptions.html`, tambah navigasi di `layout.js`, dan hubungkan CTA di `tarif.html`.
6. **Tahap 6 — Build & Pengujian End-to-End:** Jalankan `npm run build` dan uji seluruh skenario pada Bagian 11 menggunakan Midtrans Sandbox.

---

## 11. Rencana Pengujian (Test Plan)

### 11.1. Pengujian API, Webhook & RBAC

| No | Skenario Uji | Aktor | Expected Result |
| :---: | :--- | :--- | :--- |
| 1 | `POST /api/subscriptions` dengan tarif aktif `IDR` dan `qty: 3` | `operator` / `admin` | `201 Created`, terbuat 1 subscription (`pending_payment`) + 1 invoice (`unpaid`), `total_amount = price × 3`, `snap_token` terisi, `last_invoice_id` menunjuk invoice tsb. |
| 2 | `POST /api/subscriptions` dengan tarif `unit: "USD"` atau `is_active: false` | `operator` | `400 Bad Request` / `404 Not Found` (ditolak). |
| 3 | `POST /api/subscriptions` / `renew` / `cancel` / `pay` | `viewer` | `403 Forbidden` (read-only). |
| 4 | `GET /api/subscriptions` & `GET /api/subscriptions/:id` milik user lain | `operator` | Hanya melihat miliknya sendiri; akses ID user lain mengembalikan `403`/`404`. |
| 5 | `POST /api/webhooks/midtrans` dengan `signature_key` salah atau `gross_amount` tidak cocok | Eksternal | `403 Forbidden` / `400 Bad Request`, data tidak berubah. |
| 6 | `POST /api/webhooks/midtrans` valid (`settlement`) untuk invoice `initial` (`monthly`, `qty: 3`) | Midtrans | `200 OK`, invoice → `paid`, subscription → `active`, `start_periode = paidAt`, `end_periode = paidAt + 3 bulan`. |
| 7 | `POST /api/webhooks/midtrans` dikirim ulang 2x untuk invoice yang sama (idempotency) | Midtrans | `200 OK`, `end_periode` **tidak** bertambah dua kali. |
| 8 | `POST /api/subscriptions/:id/renew` saat masih ada invoice `unpaid` (tanpa flag replace) | `operator` | `409 Conflict` mengembalikan `active_invoice_id`. |
| 9 | `POST /api/subscriptions/:id/renew` dengan `replace_pending_invoice: true` | `operator` | `201 Created`, invoice lama → `cancelled`, invoice baru diterbitkan & `last_invoice_id` diperbarui. |
| 10 | Bayar invoice `renewal` (`qty: 1`) saat langganan masih `active` (sisa 10 hari) | Midtrans | `start_periode` tetap, `end_periode` bertambah +1 bulan dari `end_periode` lama (sisa 10 hari tidak hangus). |
| 11 | `POST /api/invoices/:id/sync` setelah bayar di Midtrans Simulator (tanpa webhook masuk) | `operator` | Status ditarik dari Midtrans API → invoice `paid`, langganan otomatis aktif. |
| 12 | `POST /api/subscriptions` dengan paket gratis (`price === 0`) | `operator` | `201 Created`, tanpa panggil Midtrans, invoice langsung `paid` & langganan langsung `active`. |
| 13 | `DELETE /api/tarif/:id` untuk tarif yang sudah dipakai langganan | `super_admin` | `409 Conflict` dengan pesan agar menonaktifkan `is_active = false`. |
| 14 | Scheduler berjalan saat `due_at` / `end_periode` sudah lewat | BullMQ | Invoice `unpaid`/`pending` → `expired`; subscription `active` → `expired`; pengingat H-7/H-3/H-1 terkirim sekali. |

### 11.2. Pengujian UI Dashboard

1. Login sebagai `operator`: buka `/tarif` → pastikan tidak ada tombol CRUD → klik **"Berlangganan →"** → modal di `/subscriptions` terbuka dengan tarif terpilih → ubah `qty` → pastikan estimasi total & periode berubah *live* → submit → Popup Midtrans Snap tampil tanpa error CSP.
2. Buka **"Riwayat Invoice"** pada langganan yang sudah diperpanjang → pastikan seluruh invoice (awal, batal/expired, perpanjangan) tampil terurut lengkap dengan tombol **Cetak Struk**.
3. Login sebagai `viewer`: pastikan dapat melihat `/tarif` dan `/subscriptions` beserta riwayat invoice secara *read-only*, tanpa tombol buat/bayar/perpanjang.
4. Login sebagai `super_admin` / `admin`: pastikan tab **"Semua Pelanggan"** menampilkan seluruh langganan user dengan benar.
