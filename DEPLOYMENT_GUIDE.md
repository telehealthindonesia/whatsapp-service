# 🚀 Panduan CI/CD: Auto-Deploy ke VPS via GitHub Actions

Dokumentasi ini menjelaskan alur kerja otomatisasi **CI/CD (Continuous Integration & Continuous Deployment)** untuk layanan **WhatsApp Service** langsung dari **Laptop → GitHub Actions → VPS** (tanpa AWS ECR / container registry eksternal).

---

## 📌 1. Diagram Alur CI/CD

```text
[Laptop / Developer]
       │
       ▼ (git push origin main)
[GitHub Repository: whatsapp-service]
       │
       ▼ (Trigger GitHub Actions Runner: ubuntu-latest)
  1. Checkout kode sumber
  2. Verifikasi build TypeScript (npm ci && npm run build)
  3. Kirim source code terbaru ke VPS via SSH (tanpa menimpa .env, sessions, uploads)
       │
       ▼ (Eksekusi otomatis di dalam VPS via SSH)
  4. Pastikan Docker network tsi-network tersedia
  5. docker compose -f docker-compose.prod.yml up -d --build
  6. Health check status aplikasi (port 3500) & membersihkan image dangling serta build cache lama (> 7 hari)
```

---

## 🔒 2. Daftar Secrets & Variables di GitHub Repository

Masuk ke **GitHub Repo** > **Settings** > **Secrets and variables** > **Actions**:

### A. Repository Secrets (Wajib)
| Nama Secret | Deskripsi | Contoh Nilai |
| :--- | :--- | :--- |
| `VPS_HOST` | IP Publik atau Hostname VPS Anda | `103.123.45.67` |
| `VPS_USERNAME` | User SSH di VPS (memiliki akses docker) | `root` atau `ubuntu` |
| `VPS_SSH_KEY` | Private SSH Key (format PEM/OpenSSH) | `-----BEGIN OPENSSH PRIVATE KEY----- ...` |
| `VPS_PORT` *(Opsional)* | Port SSH server (default: `22`) | `22` |

### B. Repository Variables *(Opsional - sudah ada default di workflow)*
| Nama Variable | Default jika kosong | Keterangan |
| :--- | :--- | :--- |
| `VPS_DEPLOY_PATH` | `/var/www/whatsapp-service` | Lokasi folder project di VPS |

---

## 🖥️ 3. Persiapan di VPS Server

### 1. Instalasi Docker & Compose
Pastikan VPS sudah memiliki Docker Engine dan Docker Compose:
```bash
docker --version
docker compose version
```

### 2. Buat Direktori & File Konfigurasi `.env`
Login ke VPS Anda dan buat folder deployment:
```bash
mkdir -p /var/www/whatsapp-service/sessions /var/www/whatsapp-service/uploads
cd /var/www/whatsapp-service
nano .env
```

Isi file `.env` di VPS:
```env
PORT=3500
NODE_ENV=production
API_KEY=secret_api_key_whatsapp_tsi

# Dashboard login credentials (ganti dengan password kuat di production)
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=ganti_dengan_password_kuat
DASHBOARD_COOKIE_SECURE=true

# Session directory di container
SESSION_DIR=/app/sessions

# Redis dihubungkan via Docker network internal
REDIS_HOST=redis
REDIS_PORT=6500

# Webhook backend Anda
WEBHOOK_URL=https://api.tsi.id/api/whatsapp/webhook
WEBHOOK_SECRET=secret_webhook_key

# Anti-ban delay
MIN_MESSAGE_DELAY_MS=2000
MAX_MESSAGE_DELAY_MS=4000
ENABLE_TYPING_SIMULATION=true

# Firebase Realtime Database (opsional - aktif otomatis jika diisi)
FIREBASE_DATABASE_URL=https://your-project-id-default-rtdb.asia-southeast1.firebasedatabase.app
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxx@your-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
# Atau gunakan file JSON service account di folder sessions:
# FIREBASE_SERVICE_ACCOUNT_PATH=/app/sessions/firebase-service-account.json
```

---

## 🛡️ 4. Catatan Penting: Persistensi Sesi WhatsApp

Saat CI/CD melakukan update kode dan me-restart container, sesi login WhatsApp **TIDAK AKAN HILANG / TIDAK LOGOUT**.

- Proses transfer kode dari GitHub Actions mengecualikan folder `sessions`, `uploads`, dan file `.env`.
- Folder `/app/sessions` di dalam container dimounting secara persisten ke folder `/var/www/whatsapp-service/sessions` di VPS host:
```yaml
volumes:
  - ./sessions:/app/sessions
  - ./uploads:/app/uploads
```
Kredensial Baileys tetap tersimpan aman di host VPS selama Anda tidak menghapus folder `sessions` tersebut.

Dashboard di `/` diproteksi dengan login **Username & Password**. Set `DASHBOARD_USERNAME` dan `DASHBOARD_PASSWORD` pada `.env` VPS sebelum menjalankan container. Setelah login, halaman `/settings` dapat digunakan untuk mengubah username atau password; perubahan disimpan terenkripsi (`scrypt` hash) di folder `sessions`. Gunakan `DASHBOARD_COOKIE_SECURE=true` di production yang diakses lewat HTTPS.

---

## 🌐 5. Konfigurasi Caddy Reverse Proxy (Domain & SSL)

Pastikan DNS `wa.atmsehat.co.id` mengarah ke IP publik VPS dan container Caddy bergabung ke Docker network `tsi-network`. Jika Caddy belum terhubung, jalankan sekali di VPS:

```bash
docker network connect tsi-network <nama-container-caddy>
```

Tambahkan konfigurasi berikut ke Caddyfile yang digunakan Caddy:

```caddyfile
wa.atmsehat.co.id {
    import tenant_common

    reverse_proxy whatsapp-service-app:3500 {
        lb_try_duration 5s
        header_up X-Real-IP {remote_host}
    }
}
```

Contoh ini tersedia di [`Caddyfile.example`](./Caddyfile.example). Caddy akan mengurus HTTPS otomatis jika port 80 dan 443 pada VPS dapat diakses dari internet. Port container hanya di-bind ke `127.0.0.1` pada host dan Caddy meneruskan trafik ke aplikasi melalui `tsi-network`.

---

## 🧪 6. Menjalankan CI/CD

Dari laptop, cukup push ke branch `main`:
```bash
git add .
git commit -m "feat: deploy directly to VPS via GitHub Actions"
git push origin main
```
Atau jalankan secara manual melalui menu tab **Actions** di GitHub repository > **Deploy WhatsApp Service to VPS** > **Run workflow**.
