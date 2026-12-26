# Perencanaan Fitur Enforcement Langganan & Kuota (`quotaService`)

Dokumen ini berisi perencanaan lengkap untuk mengaktifkan **pembatasan otomatis (enforcement)** berdasarkan paket langganan aktif (`subscriptions.tarif_snapshot.limits`) di **TSI WhatsApp Gateway Service**.

---

## 1. Tujuan

Menghubungkan paket langganan aktif yang sudah dibeli user (melalui `/subscriptions` & Midtrans) agar secara nyata mengontrol akses dan kuota pemakaian layanan:
1. **Wajib Langganan Aktif:** User non-`super_admin` harus memiliki minimal 1 langganan berstatus `active` (`end_periode > now`) untuk pairing WhatsApp, membuat API Key, mengirim pesan, atau menjalankan broadcast.
2. **Kuota Pesan Bulanan (`max_messages_per_month`):** Menghitung dan membatasi jumlah pesan keluar per bulan (`YYYY-MM`) secara persisten di Firebase RTDB.
3. **Akses Fitur Broadcast (`allow_broadcast`):** Memblokir endpoint `POST /api/messages/broadcast` jika paket aktif user memiliki `allow_broadcast === false` (misal paket Starter).
4. **Batas Jumlah API Key (`max_api_keys`):** Membatasi pembuatan API Key baru di `POST /api/api-keys` sesuai kuota paket.
5. **Visibilitas Pemakaian (Quota Widget):** Menyediakan endpoint `GET /api/subscriptions/quota` dan tampilan *progress bar* pemakaian kuota di dashboard `/subscriptions`.

---

## 2. Aturan Bisnis & Agregasi Entitlement

### 2.1. Bypass `super_admin` & Feature Flag
- Akun **`super_admin`** selalu mendapatkan akses **unlimited (bypass)** agar operasional sistem, troubleshooting, dan pengiriman notifikasi WA otomatis tidak pernah terblokir.
- Disediakan konfigurasi `.env`:
  ```env
  SUBSCRIPTION_ENFORCEMENT_ENABLED=true
  ```
  Jika diset `false`, seluruh pemeriksaan kuota tetap melacak metrik namun tidak memblokir request (berguna saat migrasi/maintenance).

### 2.2. Agregasi Multi-Langganan Aktif
Jika seorang user memiliki lebih dari satu langganan berstatus `active` (`end_periode > sekarang`):
- `max_sessions`: `null` (unlimited) jika salah satu paket `null`; selain itu **dijumlahkan**.
- `max_messages_per_month`: `null` (unlimited) jika salah satu paket `null`; selain itu **dijumlahkan**.
- `max_api_keys`: `null` (unlimited) jika salah satu paket `null`; selain itu **dijumlahkan**.
- `allow_broadcast`: `true` jika **minimal satu** langganan aktif mengizinkan broadcast.

---

## 3. Struktur Data Pemakaian (`monthlyUsage`)

Disimpan di Firebase Realtime Database pada path:
```text
whatsapp/monthlyUsage/{user_id}/{YYYY-MM}
```
Contoh isi node:
```json
{
  "messages_sent": 1245,
  "updated_at": "2026-12-26T07:45:00.000Z"
}
```
- Key bulan (`YYYY-MM`) dihitung mengikuti timezone konfigurasi (`REPORT_TIMEZONE`, default `Asia/Jakarta`).
- Pembaruan menggunakan RTDB `.transaction()` agar aman dari *race condition* ketika beberapa request API masuk bersamaan.

---

## 4. Titik Enforcement (Integration Points)

| Endpoint / Fitur | File | Validasi yang Diterapkan | HTTP Error |
| :--- | :--- | :--- | :---: |
| `GET /api/session/qr`, `POST /api/session/pairing-code`, `POST /api/session/restart` | `src/controllers/sessionController.ts` | Wajib memiliki langganan aktif (`max_sessions >= 1`). | `403 Forbidden` |
| `POST /api/messages/send-text`, `send-media`, `send-location` | `src/controllers/messageController.ts` | Wajib langganan aktif + sisa kuota pesan bulanan `>= 1`, lalu increment `+1`. | `403` / `429` |
| `POST /api/messages/broadcast` | `src/controllers/messageController.ts` | Wajib langganan aktif + `allow_broadcast === true` + sisa kuota pesan bulanan `>= recipients.length`, lalu increment `+recipients.length`. | `403` / `429` |
| `POST /api/api-keys` | `src/routes/apiKeyRoutes.ts` | Wajib langganan aktif + jumlah API Key saat ini `< max_api_keys`. | `403 Forbidden` |
| `GET /api/subscriptions/quota` | `src/routes/subscriptionRoutes.ts` | Mengembalikan ringkasan entitlement, pemakaian bulan ini, dan sisa kuota user login. | `200 OK` |

---

## 5. Daftar File Baru & Modifikasi

| Status | Path File | Tanggung Jawab |
| :---: | :--- | :--- |
| **Baru** | `src/services/quotaService.ts` | Agregasi entitlement aktif user, counter `monthlyUsage` atomic RTDB, helper `assertActiveSubscriptionForSession`, `assertAndConsumeMessageQuota`, `assertCanCreateApiKey`, dan `getUserQuotaSummary`. |
| **Ubah** | `src/config/env.ts` & `.env.example` | Tambah `SUBSCRIPTION_ENFORCEMENT_ENABLED=true`. |
| **Ubah** | `src/controllers/sessionController.ts` | Enforce langganan aktif saat pairing/QR/restart. |
| **Ubah** | `src/controllers/messageController.ts` | Enforce langganan aktif, `allow_broadcast`, dan kuota pesan bulanan pada `sendText`, `sendMedia`, `sendLocation`, dan `broadcast`. |
| **Ubah** | `src/routes/apiKeyRoutes.ts` | Enforce langganan aktif dan batas `max_api_keys` pada `POST /api/api-keys`. |
| **Ubah** | `src/routes/subscriptionRoutes.ts` | Tambah endpoint `GET /api/subscriptions/quota`. |
| **Ubah** | `src/public/subscriptions.html` | Tambah panel **Kuota & Pemakaian Bulan Ini** (progress bar pesan, API Key, status Broadcast, dan banner peringatan bila belum ada langganan aktif). |
| **Ubah** | `src/docs/swagger.ts` | Dokumentasi OpenAPI untuk `GET /api/subscriptions/quota`. |

---

## 6. Rencana Pengujian

1. User tanpa langganan aktif mencoba pairing WA / buat API Key / kirim pesan → ditolak `403` dengan pesan jelas mengarahkan ke `/subscriptions`.
2. User dengan paket **Starter** (`allow_broadcast: false`, `max_messages_per_month: 1000`, `max_api_keys: 2`):
   - `POST /api/messages/broadcast` → ditolak `403`.
   - `POST /api/messages/send-text` → berhasil & `monthlyUsage` bertambah `+1`.
   - Membuat API Key ke-3 → ditolak `403` (batas 2 tercapai).
3. User dengan paket **Basic** (`allow_broadcast: true`, `max_messages_per_month: 5000`):
   - Broadcast berhasil selama `used + recipients.length <= 5000`; jika melebihi → ditolak `429` dengan info sisa kuota.
4. `super_admin` tetap dapat menggunakan seluruh fitur tanpa batasan (`is_bypass: true`).
