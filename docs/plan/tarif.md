# Perencanaan Fitur Manajemen Tarif Langganan (`tarif_apps`)

Dokumen ini berisi perencanaan lengkap dan detail untuk pengembangan fitur **Manajemen Tarif Langganan** pada layanan **TSI WhatsApp Gateway Service**. Perencanaan disesuaikan dengan arsitektur codebase saat ini (TypeScript, Express 5, Zod, Firebase Realtime Database, Redis Session, dan Dashboard HTML/CSS/JS).

---

## 1. Latar Belakang & Tujuan

Untuk mendukung model langganan (subscription) pada layanan WhatsApp Service dengan dukungan multi-mata uang, periode penagihan, kuota teknis per paket, serta tampilan katalog yang siap pakai untuk pengguna maupun publik, sistem memerlukan pengelolaan katalog paket tarif yang fleksibel dan terpusat.

**Tujuan utama:**
1. Menyediakan penyimpanan data paket tarif pada tabel/node `tarif_apps` termasuk fitur, kuota teknis, harga promo, masa uji coba, dan urutan tampilan.
2. Memberikan kendali penuh (CRUD + aktivasi/non-aktivasi tarif) **khusus kepada `super_admin`**.
3. Memberikan akses **lihat tarif (read-only)** kepada pengguna selain `super_admin` (`admin`, `operator`, `viewer`, dan konsumen API) serta menyediakan endpoint publik untuk katalog tarif aktif.
4. Menyediakan REST API yang terdokumentasi di Swagger serta antarmuka Dashboard yang informatif, responsif, dan dilengkapi tombol aksi (*Call-to-Action* / CTA) untuk pengajuan langganan.

---

## 2. Struktur Data (`tarif_apps`)

### 2.1. Spesifikasi Field

| Field | Tipe Data | Wajib | Default | Keterangan |
| :--- | :--- | :---: | :--- | :--- |
| `id` | `string` | Ya (Auto) | `trf_<16-hex>` | Primary key unik (contoh: `trf_9f8a7b6c5d4e3f21`), konsisten dengan pola `usr_<16-hex>` pada `userService.ts`. |
| `name` | `string` | Ya | - | Nama paket tarif (2–120 karakter, di-trim). Contoh: `Starter`, `Business`, `Enterprise`. |
| `description` | `string \| null` | Tidak | `null` | Deskripsi singkat paket (maksimal 1000 karakter). |
| `price` | `number` | Ya | - | Nominal harga jual paket, angka non-negatif (`>= 0`, mendukung hingga 2 angka desimal untuk mata uang seperti `USD`/`EUR`). |
| `original_price` | `number \| null` | Tidak | `null` | Harga normal sebelum diskon untuk menampilkan harga coret promo (jika diisi, harus `>= price`). |
| `unit` | `string` (ISO 4217) | Ya | `'IDR'` | Kode mata uang (*currency*) 3 huruf kapital, contoh: `IDR`, `USD`, `EUR`, `SGD`, `MYR`, dll. |
| `billed` | `'monthly' \| 'yearly'` | Ya | `'monthly'` | Periode penagihan: `monthly` (bulanan) atau `yearly` (tahunan). |
| `badge` | `string \| null` | Tidak | `null` | Label sorotan pada kartu tarif (maksimal 40 karakter). Contoh: `"Populer"`, `"Hemat 20%"`, `"Rekomendasi"`. |
| `features` | `string[]` | Tidak | `[]` | Daftar poin keunggulan/fitur paket untuk ditampilkan sebagai *checklist* pada kartu tarif (maksimal 20 item, tiap item maks 160 karakter). |
| `limits` | `TarifLimits` | Tidak | Lihat 2.2 | Batasan kuota teknis layanan WhatsApp per paket (`null` berarti *unlimited*). |
| `trial_days` | `number` | Tidak | `0` | Lama masa uji coba gratis dalam hari (bilangan bulat `0–365`). `0` berarti tanpa trial. |
| `sort_order` | `number` | Tidak | `0` | Urutan tampilan katalog (bilangan bulat `>= 0`, angka lebih kecil tampil lebih dulu). |
| `is_active` | `boolean` | Ya | `true` | Status ketersediaan tarif. `true` = tampil di katalog aktif & publik, `false` = arsip/non-aktif. |
| `created_at` | `string` (ISO-8601) | Ya (Auto) | Waktu buat | Timestamp UTC saat data tarif pertama kali dibuat (contoh: `2026-12-26T05:30:00.000Z`). |
| `update_at` | `string` (ISO-8601) | Ya (Auto) | Waktu ubah | Timestamp UTC saat data tarif terakhir diperbarui. |

> **Catatan Penamaan Field:** Sesuai spesifikasi awal, nama field timestamp pembaruan tetap menggunakan **`update_at`** (bukan `updated_at`) secara konsisten di seluruh layer (database, service, API response, Swagger, dan UI).

### 2.2. Sub-Struktur `limits` (`TarifLimits`)

| Field | Tipe Data | Default | Keterangan |
| :--- | :--- | :---: | :--- |
| `max_sessions` | `number \| null` | `null` | Maksimal sesi/nomor WhatsApp aktif per user (`>= 1`, atau `null` = *unlimited*). |
| `max_messages_per_month` | `number \| null` | `null` | Kuota maksimal pesan keluar per bulan (`>= 1`, atau `null` = *unlimited*). |
| `max_api_keys` | `number \| null` | `null` | Maksimal jumlah API Key yang dapat dibuat (`>= 1`, atau `null` = *unlimited*). |
| `allow_broadcast` | `boolean` | `true` | Mengizinkan atau membatasi akses fitur Broadcast. |

### 2.3. Representasi di Firebase Realtime Database (RTDB)

Mengikuti konvensi penyimpanan pada `src/services/firebaseDb.ts` dan `src/services/userService.ts` (`whatsapp/users`, `whatsapp/messages`), data `tarif_apps` disimpan pada path:

- **Node Utama:** `whatsapp/tarif_apps/{id}`

Contoh struktur JSON di RTDB:

```json
{
  "whatsapp": {
    "tarif_apps": {
      "trf_a1b2c3d4e5f67890": {
        "id": "trf_a1b2c3d4e5f67890",
        "name": "Paket Starter",
        "description": "Cocok untuk UMKM dan toko online yang baru mulai mengotomasi notifikasi WhatsApp.",
        "price": 99000,
        "original_price": 129000,
        "unit": "IDR",
        "billed": "monthly",
        "badge": "Hemat 23%",
        "features": [
          "1 Nomor WhatsApp Aktif",
          "Kuota 5.000 Pesan / Bulan",
          "REST API & Webhook Realtime",
          "Dashboard Monitoring & Chat Log"
        ],
        "limits": {
          "max_sessions": 1,
          "max_messages_per_month": 5000,
          "max_api_keys": 2,
          "allow_broadcast": false
        },
        "trial_days": 7,
        "sort_order": 1,
        "is_active": true,
        "created_at": "2026-12-26T05:30:00.000Z",
        "update_at": "2026-12-26T05:30:00.000Z"
      },
      "trf_1234567890abcdef": {
        "id": "trf_1234567890abcdef",
        "name": "Paket Pro",
        "description": "Solusi lengkap dengan broadcast terjadwal dan kapasitas antrean tinggi.",
        "price": 249000,
        "original_price": null,
        "unit": "IDR",
        "billed": "monthly",
        "badge": "Populer",
        "features": [
          "Hingga 5 Nomor WhatsApp Aktif",
          "Kuota 50.000 Pesan / Bulan",
          "Fitur Broadcast & Laporan Otomatis",
          "Prioritas Antrean BullMQ"
        ],
        "limits": {
          "max_sessions": 5,
          "max_messages_per_month": 50000,
          "max_api_keys": 10,
          "allow_broadcast": true
        },
        "trial_days": 14,
        "sort_order": 2,
        "is_active": true,
        "created_at": "2026-12-26T05:31:00.000Z",
        "update_at": "2026-12-26T05:31:00.000Z"
      }
    }
  }
}
```

### 2.4. Aturan Integritas Data

1. **Unik per Kombinasi `(name, unit, billed)`**:
   - Sistem mengizinkan nama paket yang sama untuk periode (`billed`) atau mata uang (`unit`) berbeda (misal `Paket Pro` dalam `IDR/monthly`, `IDR/yearly`, dan `USD/monthly`).
   - Sistem menolak pembuatan/pembaruan jika sudah ada tarif lain dengan kombinasi `name` (case-insensitive, trimmed), `unit`, dan `billed` yang sama (`409 Conflict`).
2. **Validasi Mata Uang (`unit`)**:
   - Dinormalisasi ke huruf kapital (uppercase), tepat 3 huruf alfabet sesuai standar kode mata uang ISO 4217 (`/^[A-Z]{3}$/`), misalnya `IDR`, `USD`, `EUR`, `SGD`, `MYR`, `GBP`, `JPY`, `AUD`.
3. **Validasi Harga (`price` & `original_price`)**:
   - `price` harus angka finite `>= 0` (mendukung paket gratis `0`), maks 2 desimal, batas wajar maks `1_000_000_000`.
   - Jika `original_price` diisi (tidak `null`), nilainya harus `>= price` (jika lebih kecil dari `price`, ditolak dengan `400 Bad Request`).
4. **Normalisasi `features`**:
   - Setiap item di-trim, item kosong dibuang otomatis, maksimal 20 item.
5. **Soft Disable vs Hard Delete**:
   - `super_admin` dapat menonaktifkan tarif melalui `is_active: false` tanpa menghapus data historis.
   - Fitur `DELETE` tetap disediakan untuk membersihkan tarif yang salah input atau belum pernah digunakan.

---

## 3. Hak Akses & Keamanan (RBAC)

Mengacu pada role yang sudah tersedia di `src/services/dashboardAuth.ts` (`SessionRole = 'super_admin' | 'admin' | 'operator' | 'viewer'`), berikut matriks hak akses fitur manajemen tarif:

| Aksi / Endpoint | `super_admin` | `admin` | `operator` | `viewer` | API Key | Publik (Tanpa Login) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Buka halaman `/tarif` | Ya (Mode Kelola) | Ya (Read-only) | Ya (Read-only) | Ya (Read-only) | - | Redirect `/login` |
| `GET /api/public/tarif` (tarif aktif) | Ya | Ya | Ya | Ya | Ya | **Ya** (Rate-limited) |
| `GET /api/tarif` (lihat tarif aktif) | Ya | Ya | Ya | Ya | Ya | `401` |
| `GET /api/tarif` (lihat tarif non-aktif) | Ya | **Ya** (Read-only) | Tidak | Tidak | Tidak | `401` |
| `GET /api/tarif/:id` | Ya (semua) | Ya (semua) | Ya (hanya aktif) | Ya (hanya aktif) | Ya (hanya aktif) | `401` |
| `POST /api/tarif` (tambah tarif) | **Ya** | `403` | `403` | `403` | `403` | `401` |
| `PATCH /api/tarif/:id` (edit / toggle aktif) | **Ya** | `403` | `403` | `403` | `403` | `401` |
| `DELETE /api/tarif/:id` (hapus tarif) | **Ya** | `403` | `403` | `403` | `403` | `401` |

### Penjelasan & Prinsip Keamanan

1. **Backend Enforcement**:
   - Seluruh endpoint mutasi (`POST`, `PATCH`, `DELETE`) dilindungi langsung oleh middleware `requireSuperAdminSession` dari `src/services/dashboardAuth.ts`.
   - Penyembunyian tombol aksi di frontend hanya untuk UX, bukan satu-satunya lapisan keamanan.
2. **Pemisahan Visibilitas `admin` vs `operator`/`viewer`**:
   - `super_admin`: Akses penuh (lihat semua + CRUD).
   - `admin`: *Read-only* terhadap seluruh tarif (aktif maupun non-aktif) untuk kebutuhan pemantauan operasional dan dukungan pelanggan, namun tidak dapat mengubah data.
   - `operator`, `viewer`, API Key, dan endpoint publik: Hanya dapat melihat tarif yang aktif (`is_active === true`). Permintaan `GET /api/tarif/:id` untuk tarif non-aktif mengembalikan `404 Not Found`.
3. **Proteksi Endpoint Publik (`GET /api/public/tarif`)**:
   - Dilindungi *IP rate limiter* (misal 60 request / menit per IP via Redis dengan fallback in-memory) untuk mencegah penyalahgunaan/scraping berlebihan.
   - Hanya mengekspos field katalog yang relevan dan selalu memfilter `is_active === true`.
4. **Audit Logging**:
   - Setiap operasi `create`, `update`, `toggle status`, dan `delete` dicatat menggunakan `logger.info` (`pino`) beserta `actorId`, `actorUsername`, `tarifId`, dan ringkasan perubahan.
5. **Proteksi XSS**:
   - Seluruh tampilan teks (`name`, `description`, `badge`, `features[]`) di frontend wajib melalui fungsi `escapeHtml` sebelum dirender ke DOM.

---

## 4. Desain Arsitektur & File yang Terlibat

```mermaid
flowchart LR
    Pub["Landing Page / Public Client"] -->|GET /api/public/tarif| RateLimit["IP Rate Limiter"]
    RateLimit --> PubRoute["Public Tarif Route"]
    UI["Dashboard UI<br/>src/public/tarif.html"] -->|HTTP + Session Cookie| Server["Express App<br/>src/server.ts"]
    Ext["External Client"] -->|HTTP + x-api-key| Server
    Server --> Auth["Middleware<br/>apiKeyAuth / requireSuperAdminSession"]
    Auth --> Routes["Tarif Routes<br/>src/routes/tarifRoutes.ts"]
    PubRoute --> Service["Tarif Service<br/>src/services/tarifService.ts"]
    Routes -->|Zod Validation| Service
    Service --> RTDB["Firebase Realtime DB<br/>whatsapp/tarif_apps"]
```

### Daftar File Baru & Modifikasi

| Status | Path File | Tanggung Jawab |
| :---: | :--- | :--- |
| **Baru** | `src/services/tarifService.ts` | Logika bisnis, interaksi RTDB (`whatsapp/tarif_apps`), normalisasi record, cek duplikasi `(name, unit, billed)`, sorting, dan `TarifServiceError`. |
| **Baru** | `src/routes/tarifRoutes.ts` | Endpoint terautentikasi `/api/tarif` (CRUD + filter), validasi Zod, dan penerapan RBAC (`requireSuperAdminSession` untuk mutasi). |
| **Baru** | `src/routes/publicTarifRoutes.ts` | Endpoint publik `GET /api/public/tarif` (khusus `is_active: true`) dengan IP rate limiter. |
| **Baru** | `src/public/tarif.html` | Halaman Dashboard Tarif Langganan (hero banner, grid 4 kolom katalog + CTA untuk non-`super_admin`, mode manajemen CRUD + pratinjau katalog untuk `super_admin`). |
| **Baru** | `src/scripts/seedTarif.ts` | Script seed idempoten (`npm run seed:tarif`) untuk 4 paket bulanan (`Starter`, `Basic`, `Pro`, `Enterprise`) dan 4 paket tahunan (`bulanan × 12` diskon 20%). |
| **Ubah** | `src/config/env.ts` & `.env.example` | Menambahkan konfigurasi opsional `SUBSCRIPTION_CONTACT_WA` (nomor WA tujuan tombol CTA *"Pilih Paket / Hubungi Admin"*). |
| **Ubah** | `src/routes/index.ts` | Mendaftarkan `router.use('/tarif', tarifRoutes)`. |
| **Ubah** | `src/server.ts` | Mendaftarkan `app.use('/api/public/tarif', publicTarifRoutes)` sebelum `apiKeyAuth`, serta route halaman `app.get('/tarif', ...)` dengan akses `'any'`. |
| **Ubah** | `src/public/assets/layout.js` | Menambahkan ikon dan item navigasi **Tarif Langganan** (`/tarif`) pada sidebar grup **Utama**. |
| **Ubah** | `src/docs/swagger.ts` | Menambahkan tag, schema `TarifApp` & `TarifLimits`, serta dokumentasi OpenAPI untuk `/api/tarif` dan `/api/public/tarif`. |

---

## 5. Spesifikasi REST API

### 5.1. `GET /api/public/tarif` — Katalog Tarif Publik (Tanpa Login)

Mengambil daftar tarif aktif untuk ditampilkan di *landing page*, halaman `/login`, atau aplikasi eksternal.

- **Akses:** Publik (tanpa login / tanpa API Key), dilindungi *IP rate limit* (60 req/menit).
- **Query Parameters:**
  - `unit` *(opsional)*: kode mata uang (`IDR`, `USD`, `EUR`, dll.)
  - `billed` *(opsional)*: `monthly` | `yearly`
- **Filter tetap:** Selalu hanya mengembalikan tarif dengan `is_active === true`.

**Response `200 OK`:**
```json
{
  "success": true,
  "data": [
    {
      "id": "trf_a1b2c3d4e5f67890",
      "name": "Paket Starter",
      "description": "Cocok untuk UMKM dan toko online.",
      "price": 99000,
      "original_price": 129000,
      "unit": "IDR",
      "billed": "monthly",
      "badge": "Hemat 23%",
      "features": [
        "1 Nomor WhatsApp Aktif",
        "Kuota 5.000 Pesan / Bulan"
      ],
      "limits": {
        "max_sessions": 1,
        "max_messages_per_month": 5000,
        "max_api_keys": 2,
        "allow_broadcast": false
      },
      "trial_days": 7,
      "sort_order": 1,
      "is_active": true,
      "created_at": "2026-12-26T05:30:00.000Z",
      "update_at": "2026-12-26T05:30:00.000Z"
    }
  ],
  "meta": {
    "total": 1,
    "contact_wa": "6281234567890"
  }
}
```

---

### 5.2. `GET /api/tarif` — Daftar Tarif (Terautentikasi)

Mengambil daftar tarif langganan di dalam dashboard atau via API Key.

- **Akses:** Semua user login & API Key.
- **Query Parameters:**
  - `unit` *(opsional)*: kode mata uang (`IDR`, `USD`, `EUR`, dll.)
  - `billed` *(opsional)*: `monthly` | `yearly`
  - `is_active` *(opsional, berlaku untuk `super_admin` dan `admin`)*: `true` | `false`
  - `search` *(opsional)*: pencarian pada `name`, `description`, `badge`, atau `features`
- **Urutan default:** `sort_order` ascending → `is_active` (aktif dulu) → `unit` ascending → `price` ascending → `created_at` descending.

**Response `200 OK`:**
```json
{
  "success": true,
  "data": [ /* array of TarifAppRecord */ ],
  "meta": {
    "total": 2,
    "can_manage": true,
    "can_view_inactive": true,
    "contact_wa": "6281234567890"
  }
}
```
> - `meta.can_manage`: `true` hanya untuk `super_admin`.
> - `meta.can_view_inactive`: `true` untuk `super_admin` dan `admin`.
> - `meta.contact_wa`: nomor WA admin dari `SUBSCRIPTION_CONTACT_WA` (atau `null` jika tidak diset) untuk tombol CTA di kartu tarif.

---

### 5.3. `GET /api/tarif/:id` — Detail Tarif

Mengambil satu data tarif berdasarkan `id`.

- **Akses:** Semua user login & API Key.
- **Validasi Path:** `id` harus sesuai pola `/^trf_[a-f0-9]{16}$/`.
- **Aturan Visibilitas:** Tarif `is_active: false` hanya dapat diakses oleh `super_admin` dan `admin`; role lain menerima `404 Not Found`.

---

### 5.4. `POST /api/tarif` — Tambah Tarif Baru

Membuat paket tarif baru pada `tarif_apps`.

- **Akses:** **Hanya `super_admin`** (`requireSuperAdminSession`).
- **Request Body:**
```json
{
  "name": "Paket Pro",
  "description": "Multi-operator, broadcast terjadwal, dan prioritas antrean.",
  "price": 249000,
  "original_price": 299000,
  "unit": "IDR",
  "billed": "monthly",
  "badge": "Populer",
  "features": [
    "Hingga 5 Nomor WhatsApp Aktif",
    "Kuota 50.000 Pesan / Bulan",
    "Fitur Broadcast & Laporan Otomatis"
  ],
  "limits": {
    "max_sessions": 5,
    "max_messages_per_month": 50000,
    "max_api_keys": 10,
    "allow_broadcast": true
  },
  "trial_days": 14,
  "sort_order": 2,
  "is_active": true
}
```
- **Aturan Validasi Zod:**
  - `name`: `string`, trim, min 2, max 120.
  - `description`: `string | null`, opsional, trim, max 1000 (string kosong → `null`).
  - `price`: `number`, finite, min `0`, max `1_000_000_000`, maks 2 desimal.
  - `original_price`: `number | null`, opsional, finite, min `0`, max `1_000_000_000`, maks 2 desimal, harus `>= price` jika tidak `null`.
  - `unit`: `string`, trim, transform ke uppercase, regex `/^[A-Z]{3}$/`, default `'IDR'`.
  - `billed`: enum `'monthly' | 'yearly'`.
  - `badge`: `string | null`, opsional, trim, max 40 (string kosong → `null`).
  - `features`: `string[]`, opsional, default `[]`, maks 20 item, tiap item trim min 1 max 160 karakter.
  - `limits`: objek opsional dengan `max_sessions` (`int >= 1 | null`), `max_messages_per_month` (`int >= 1 | null`), `max_api_keys` (`int >= 1 | null`), `allow_broadcast` (`boolean`, default `true`).
  - `trial_days`: `number`, integer `0–365`, opsional, default `0`.
  - `sort_order`: `number`, integer `0–9999`, opsional, default `0`.
  - `is_active`: `boolean`, opsional, default `true`.

**Response `201 Created`:** Mengembalikan `{ success: true, message: "Tarif berhasil ditambahkan.", data: { ... } }`.

---

### 5.5. `PATCH /api/tarif/:id` — Ubah Data / Status Tarif

Memperbarui sebagian atau seluruh field tarif yang ada, termasuk mengaktifkan atau menonaktifkan `is_active`.

- **Akses:** **Hanya `super_admin`** (`requireSuperAdminSession`).
- **Validasi Silang:** Saat `price` atau `original_price` diubah sebagian, validasi `effectiveOriginalPrice >= effectivePrice` dilakukan terhadap nilai gabungan dengan data lama di database.
- Field `update_at` otomatis diperbarui ke waktu ISO UTC saat ini; `created_at` dan `id` bersifat immutable.

**Response `200 OK`:** Mengembalikan `{ success: true, message: "Tarif berhasil diperbarui.", data: { ... } }`.

---

### 5.6. `DELETE /api/tarif/:id` — Hapus Tarif

Menghapus data tarif dari `tarif_apps`.

- **Akses:** **Hanya `super_admin`** (`requireSuperAdminSession`).

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Tarif berhasil dihapus."
}
```

### 5.7. Daftar Kode Error Standar

| HTTP Code | Kondisi |
| :---: | :--- |
| `400 Bad Request` | Payload tidak valid (Zod validation error, `original_price < price`, atau format `id` salah). |
| `401 Unauthorized` | Belum login atau API Key tidak valid (pada endpoint `/api/tarif`). |
| `403 Forbidden` | User non-`super_admin` mencoba mengakses `POST`, `PATCH`, atau `DELETE`. |
| `404 Not Found` | Tarif tidak ditemukan (atau non-aktif saat diakses oleh `operator`/`viewer`/API Key). |
| `409 Conflict` | Kombinasi `name`, `unit`, dan `billed` sudah terdaftar pada tarif lain. |
| `429 Too Many Requests` | Rate limit terlampaui pada `GET /api/public/tarif` atau API Key. |
| `503 Service Unavailable` | Firebase Realtime Database belum dikonfigurasi/tidak tersedia. |

---

## 6. Perancangan Service Layer (`src/services/tarifService.ts`)

Struktur fungsi dan kontrak internal:

```ts
export const TARIF_BILLED_CYCLES = ['monthly', 'yearly'] as const;
export type TarifBilledCycle = (typeof TARIF_BILLED_CYCLES)[number];

export const COMMON_CURRENCIES = ['IDR', 'USD', 'EUR', 'SGD', 'MYR', 'GBP', 'AUD', 'JPY'] as const;

export interface TarifLimits {
  max_sessions: number | null;
  max_messages_per_month: number | null;
  max_api_keys: number | null;
  allow_broadcast: boolean;
}

export interface TarifAppRecord {
  id: string;
  name: string;
  description: string | null;
  price: number;
  original_price: number | null;
  unit: string; // ISO 4217 uppercase currency code, e.g. 'IDR', 'USD', 'EUR'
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
```

**Fungsi yang diekspor:**
- `listTarifs(filters?: ListTarifFilters): Promise<TarifAppRecord[]>`
- `getTarifById(id: string, options?: { includeInactive?: boolean }): Promise<TarifAppRecord>`
- `createTarif(input: CreateTarifInput, actor?: { id: string; username: string }): Promise<TarifAppRecord>`
- `updateTarif(id: string, input: UpdateTarifInput, actor?: { id: string; username: string }): Promise<TarifAppRecord>`
- `deleteTarif(id: string, actor?: { id: string; username: string }): Promise<void>`
- `TarifServiceError` (memiliki properti `statusCode` agar otomatis tertangani oleh `src/middlewares/errorHandler.ts`).

---

## 7. Perancangan UI / UX Dashboard (`src/public/tarif.html`)

Halaman `/tarif` menggunakan komponen layout standar (`assets/layout.css` dan `assets/layout.js` dengan `window.initAppLayout`) agar konsisten dengan halaman lain seperti `users.html` dan `api-keys.html`.

### 7.1. Navigasi Sidebar (`src/public/assets/layout.js`)

- Menu baru: **Tarif Langganan** (`/tarif`) diletakkan di bagian **Utama** sehingga semua role yang sudah login dapat melihatnya.
- Ikon SVG: ikon label harga / tag (`tarif`).

### 7.2. Tampilan Katalog untuk Non-`super_admin` (`admin`, `operator`, `viewer`)

- **Header Halaman:** Judul *"Tarif Langganan"* dengan subjudul *"Daftar paket langganan TSI WhatsApp Service yang tersedia"*.
- **Filter Bar:**
  - Segmented toggle periode (`billed`): `Semua` | `Bulanan` | `Tahunan`.
  - Dropdown filter mata uang (`unit`): `Semua Mata Uang`, `IDR`, `USD`, `EUR`, dst. (dinamis dari data).
  - Khusus role `admin`: dropdown filter status (`Semua`, `Aktif`, `Non-Aktif`) tetap *read-only* untuk pemantauan.
  - Input pencarian paket (nama, deskripsi, atau fitur).
- **Hero Banner Katalog:** Menampilkan header *WhatsApp Gateway & API*, deskripsi layanan, serta badge status **• Katalog Publik Aktif**.
- **Pricing Cards Grid (Responsif 4 kolom di desktop, 2 kolom di tablet, 1 kolom di mobile):**
  - **Baris Atas Kartu**: Badge sorotan (`badge`, dengan gaya solid & border hijau khusus untuk `Populer`) di kiri dan persentase **`Hemat XX%`** otomatis dari selisih `original_price` vs `price` di kanan.
  - **Metadata Paket**: Pill `Trial X hari` di samping harga coret (jika `trial_days > 0`), keterangan `Ditagih per bulan/tahun • <unit>`, serta khusus role `admin` menampilkan badge status `Non-Aktif` (kartu non-aktif diberi tampilan redup dan tanpa tombol CTA).
  - **Blok Harga**:
    - Harga coret (`original_price`) dengan gaya *strikethrough* jika lebih besar dari `price`.
    - Harga utama (`price`) terformat otomatis sesuai `unit` (contoh: `Rp49.000/bln`, `Rp470.400/thn`, `$9.99/bln`, atau `Gratis` jika `price === 0`).
  - **Deskripsi, Checklist Fitur, & Bar Kuota Ringkas**:
    - Deskripsi singkat (`description`).
    - Daftar `features` dengan ikon centang (`✓`).
    - Kotak kuota ringkas 3 kolom (**Sesi | Kuota | Broadcast**) dengan status `Ya`/`Tidak` dan label `Unlimited` jika `null`.
  - **Tombol CTA (*Call-to-Action*)**:
    - Tombol **"Pilih Paket \<Nama\> →"** (warna hijau solid pada kartu `Populer`, slate gelap pada kartu lain).
    - Jika `SUBSCRIPTION_CONTACT_WA` tersedia, tombol membuka link WhatsApp (`https://wa.me/{contact_wa}?text=...`) dengan pesan otomatis berisi nama paket, harga, mata uang, periode, dan email/username pemohon.
    - Jika `SUBSCRIPTION_CONTACT_WA` belum dikonfigurasi, tombol membuka modal informasi kontak admin untuk aktivasi langganan.
  - Tidak ada tombol Tambah, Edit, Toggle Status, ataupun Hapus untuk role non-`super_admin`.

### 7.3. Tampilan Tambahan Khusus `super_admin`

Seluruh fitur katalog di atas ditambah kontrol manajemen penuh:
- **Topbar Action:** Tombol primer **`+ Tambah Tarif`** dan toggle tampilan (**Mode Tabel Kelola** vs **Pratinjau Katalog** agar `super_admin` bisa melihat tampilan sebagaimana dilihat user).
- **Summary Cards (KPI Ringkas):**
  - Total Paket Tarif
  - Tarif Aktif
  - Tarif Non-Aktif
- **Filter Tambahan:** Dropdown status (`Semua Status`, `Aktif`, `Non-Aktif`).
- **Tabel Kelola:**
  - Kolom: Urutan (`sort_order`), Nama & Badge, Harga (+ harga coret jika ada), Mata Uang (`unit`), Periode (`billed`), Kuota Ringkas (`limits`) & Trial, Status (`Aktif` / `Non-Aktif`), Terakhir Diubah (`update_at`), dan Aksi (`Edit`, `Aktifkan/Nonaktifkan`, `Hapus`).
- **Modal Form Tambah / Edit Tarif:**
  - **Informasi Dasar**: Nama Tarif (required), Deskripsi, Badge Sorotan (opsional), Urutan Tampil (`sort_order`).
  - **Harga & Penagihan**: Mata Uang (`unit` via input + datalist `IDR`, `USD`, `EUR`, `SGD`, `MYR`, dll.), Harga Jual (`price`), Harga Coret/Promo (`original_price`, opsional), Periode (`billed`: `monthly`/`yearly`), Masa Trial (`trial_days`), disertai pratinjau format harga live.
  - **Daftar Fitur (`features`)**: Textarea (1 baris = 1 poin fitur) agar cepat diisi/diubah oleh `super_admin`.
  - **Kuota Teknis (`limits`)**: Input angka opsional (kosongkan = Unlimited) untuk `max_sessions`, `max_messages_per_month`, `max_api_keys`, serta checkbox `allow_broadcast`.
  - **Status**: Switch/Checkbox `Aktif (is_active)`.
  - Validasi client-side sebelum submit + tombol loading state saat request berlangsung.
- **Modal Konfirmasi Hapus:** Menampilkan nama tarif yang akan dihapus beserta peringatan penghapusan permanen (dengan saran menonaktifkan `is_active` jika hanya ingin menyembunyikan).

---

## 8. Tahapan Implementasi (Roadmap)

Pelaksanaan dibagi menjadi 6 tahap berurutan agar mudah dikerjakan dan diverifikasi:

### Tahap 1 — Konfigurasi & Service Layer
- [x] Menambahkan `SUBSCRIPTION_CONTACT_WA` (opsional) di `src/config/env.ts` dan `.env.example`.
- [x] Membuat `src/services/tarifService.ts` dengan seluruh field (`id`, `name`, `description`, `price`, `original_price`, `unit`, `billed`, `badge`, `features`, `limits`, `trial_days`, `sort_order`, `is_active`, `created_at`, `update_at`), validasi duplikasi `(name, unit, billed)`, sorting, audit logging, dan `TarifServiceError`.

### Tahap 2 — REST API Terautentikasi & RBAC
- [x] Membuat `src/routes/tarifRoutes.ts` dengan validasi Zod lengkap (termasuk validasi silang `original_price >= price`).
- [x] Menerapkan `requireSuperAdminSession` pada `POST`, `PATCH`, dan `DELETE`.
- [x] Menerapkan visibilitas: `super_admin` & `admin` dapat melihat aktif/non-aktif, sedangkan `operator`/`viewer`/API Key hanya melihat `is_active: true`.
- [x] Mendaftarkan `/tarif` di `src/routes/index.ts`.

### Tahap 3 — Endpoint Publik
- [x] Membuat `src/routes/publicTarifRoutes.ts` untuk `GET /api/public/tarif` khusus tarif aktif dengan IP rate limiter (Redis + fallback in-memory).
- [x] Mendaftarkan `/api/public/tarif` di `src/server.ts` sebelum middleware `apiKeyAuth`.

### Tahap 4 — Dokumentasi Swagger
- [x] Menambahkan schema `TarifApp`, `TarifLimits`, serta dokumentasi OpenAPI untuk `/api/tarif` dan `/api/public/tarif` di `src/docs/swagger.ts`.

### Tahap 5 — Dashboard UI, Navigasi, & Seed Data
- [x] Menambahkan route halaman `GET /tarif` di `src/server.ts`.
- [x] Menambahkan menu **Tarif Langganan** di `src/public/assets/layout.js`.
- [x] Membuat `src/public/tarif.html` dengan tampilan hero banner + grid 4 kolom katalog (badge, `Hemat XX%`, harga coret, checklist fitur, bar kuota 3 kolom, tombol CTA) dan mode manajemen CRUD lengkap untuk `super_admin`.
- [x] Membuat & menjalankan `src/scripts/seedTarif.ts` (`npm run seed:tarif`) untuk 4 paket bulanan dan 4 paket tahunan (`bulanan × 12` diskon 20%) di Firebase RTDB.

### Tahap 6 — Verifikasi & Pengujian
- [x] Menjalankan `npm run build` untuk memastikan tidak ada error TypeScript.
- [ ] Menguji seluruh skenario pada Test Plan (Bagian 9) secara end-to-end di browser.

---

## 9. Rencana Pengujian (Test Plan)

### 9.1. Pengujian API & RBAC

| No | Skenario Uji | Aktor | Expected Result |
| :---: | :--- | :--- | :--- |
| 1 | `POST /api/tarif` dengan payload lengkap (`unit: "IDR"`, `billed: "monthly"`, `features`, `limits`, `badge`, `trial_days`, `sort_order`, `original_price`) | `super_admin` | `201 Created`, seluruh field tersimpan dengan `id`, `created_at`, `update_at`. |
| 2 | `POST /api/tarif` dengan nama sama tetapi `unit` atau `billed` berbeda (misal `USD`/`monthly` atau `IDR`/`yearly`) | `super_admin` | `201 Created`. |
| 3 | `POST /api/tarif` dengan kombinasi `name` + `unit` + `billed` duplikat | `super_admin` | `409 Conflict`. |
| 4 | `POST /api/tarif` dengan `price: -100`, `original_price < price`, `unit: "RUPIAH"`, atau `billed: "weekly"` | `super_admin` | `400 Bad Request` (Zod validation error). |
| 5 | `POST / PATCH / DELETE /api/tarif` | `admin` | `403 Forbidden`. |
| 6 | `POST / PATCH / DELETE /api/tarif` | `operator` / `viewer` | `403 Forbidden`. |
| 7 | `POST / PATCH / DELETE /api/tarif` | API Key | `403 Forbidden` (atau `401` karena membutuhkan sesi dashboard super admin). |
| 8 | `PATCH /api/tarif/:id` ubah `price`, `features`, `limits`, dan `is_active: false` | `super_admin` | `200 OK`, `update_at` berubah, `created_at` tetap. |
| 9 | `GET /api/tarif` saat ada tarif aktif & non-aktif | `super_admin` | Melihat semua tarif, `meta.can_manage: true`, `meta.can_view_inactive: true`. |
| 10 | `GET /api/tarif` saat ada tarif aktif & non-aktif | `admin` | Melihat semua tarif (*read-only*), `meta.can_manage: false`, `meta.can_view_inactive: true`. |
| 11 | `GET /api/tarif` dan `GET /api/tarif?is_active=false` | `operator` / `viewer` / API Key | Hanya melihat tarif `is_active: true`, `meta.can_manage: false`, `meta.can_view_inactive: false`. |
| 12 | `GET /api/tarif?unit=USD&billed=yearly` | Semua role | Mengembalikan tarif yang cocok dengan filter mata uang & periode, terurut sesuai `sort_order`. |
| 13 | `GET /api/tarif/:id` untuk tarif `is_active: false` | `operator` / `viewer` | `404 Not Found`. |
| 14 | `GET /api/public/tarif` tanpa login/cookie | Publik | `200 OK`, hanya tarif `is_active: true`; melebihi batas request mengembalikan `429`. |
| 15 | `DELETE /api/tarif/:id` | `super_admin` | `200 OK`, data terhapus dari RTDB. |
| 16 | Request saat Firebase belum dikonfigurasi | Siapa saja | `503 Service Unavailable` dengan pesan jelas. |

### 9.2. Pengujian UI Dashboard

1. Login sebagai **`super_admin`**:
   - Menu **Tarif Langganan** muncul di sidebar.
   - Tombol `+ Tambah Tarif`, switch **Mode Tabel / Pratinjau Katalog**, filter status/mata uang/periode, serta aksi Edit / Toggle Aktif / Hapus berfungsi penuh.
   - Form mendukung input fitur (per baris), kuota teknis (`limits`), harga coret (`original_price`), badge, trial, urutan (`sort_order`), dan pratinjau format harga live sesuai mata uang.
2. Login sebagai **`admin`**:
   - Dapat melihat daftar tarif aktif maupun non-aktif (filter status tersedia), namun tidak ada tombol tambah/edit/hapus.
3. Login sebagai **`operator`** atau **`viewer`**:
   - Hanya melihat kartu katalog tarif aktif (`is_active: true`) lengkap dengan badge, harga coret, checklist fitur, ringkasan kuota, dan tombol CTA *"Pilih Paket / Hubungi Admin"*.
   - Filter periode (`Bulanan`/`Tahunan`), mata uang (`unit`), dan pencarian berfungsi dengan baik.
4. Uji responsivitas tampilan di layar desktop dan mobile (sidebar drawer, tabel horizontal scroll, dan grid kartu).

---

## 10. Pertimbangan Pengembangan Lanjutan (Opsional)

Untuk iterasi berikutnya setelah manajemen master tarif (`tarif_apps`) stabil:
1. **Relasi Langganan User (`user_subscriptions`)**: Menyimpan paket tarif yang sedang digunakan user, tanggal mulai/berakhir (`expired_at`), serta snapshot `price`, `unit`, `billed`, dan `limits` saat transaksi agar perubahan tarif di masa depan tidak memengaruhi tagihan berjalan.
2. **Enforcement Kuota Otomatis**: Menghubungkan `limits` (`max_sessions`, `max_messages_per_month`, `max_api_keys`, `allow_broadcast`) ke middleware/service pengiriman pesan, pembuatan sesi Baileys, pembuatan API Key, dan endpoint broadcast.
3. **Proteksi Hapus Terrelasi**: Mencegah `DELETE` jika `tarif_apps.id` masih direferensikan oleh langganan aktif dan mengarahkan `super_admin` untuk menggunakan `is_active = false`.
