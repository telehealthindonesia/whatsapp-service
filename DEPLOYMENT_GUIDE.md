# 🚀 Panduan CI/CD: Push ke AWS ECR & Auto-Deploy ke VPS

Dokumentasi ini menjelaskan alur kerja otomatisasi **CI/CD (Continuous Integration & Continuous Deployment)** untuk layanan **WhatsApp Service** menggunakan **GitHub Actions**, **Amazon Elastic Container Registry (AWS ECR)**, dan server **VPS** (seperti Hostinger / AWS EC2 / DigitalOcean).

---

## 📌 1. Diagram Alur CI/CD

```text
[Developer / Tim]
       │
       ▼ (git push origin main)
[GitHub Repository: whatsapp-service]
       │
       ▼ (Trigger GitHub Actions Runner: ubuntu-latest)
  1. Checkout kode sumber
  2. Setup AWS Credentials & login ke AWS ECR
  3. Build Docker Image (multi-stage) dengan cache GitHub Actions (type=gha)
  4. Push Docker Image ke AWS ECR (tag: latest & commit-sha)
  5. Generate Temporary Auth Token ECR (aws ecr get-login-password)
  6. SSH Remote ke VPS Server
       │
       ▼ (Eksekusi otomatis di dalam VPS via SSH)
  7. docker login ke AWS ECR menggunakan temporary token
  8. docker pull image whatsapp-service terbaru
  9. docker compose up -d (memperbarui container tanpa menghapus sesi)
 10. Health check status koneksi & membersihkan image dangling
```

---

## 🔒 2. Daftar Secrets & Variables di GitHub Repository

Masuk ke **GitHub Repo** > **Settings** > **Secrets and variables** > **Actions**:

### A. Repository Secrets (Wajib)
| Nama Secret | Deskripsi | Contoh Nilai |
| :--- | :--- | :--- |
| `AWS_ACCESS_KEY_ID` | Access Key pengguna IAM AWS | `AKIAIOSFODNN7EXAMPLE` |
| `AWS_SECRET_ACCESS_KEY` | Secret Access Key IAM AWS | `wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY` |
| `VPS_HOST` | IP Publik atau Hostname VPS Anda | `103.123.45.67` |
| `VPS_USERNAME` | User SSH di VPS (memiliki akses docker) | `root` atau `ubuntu` |
| `VPS_SSH_KEY` | Private SSH Key (format PEM/OpenSSH) | `-----BEGIN OPENSSH PRIVATE KEY----- ...` |
| `VPS_PORT` *(Opsional)* | Port SSH server (default: `22`) | `22` |

### B. Repository Variables *(Opsional - sudah ada default di workflow)*
| Nama Variable | Default jika kosong | Keterangan |
| :--- | :--- | :--- |
| `AWS_REGION` | `ap-southeast-2` | Region AWS tempat ECR berada |
| `ECR_REPOSITORY` | `whatsapp-service` | Nama repositori ECR di AWS |
| `VPS_DEPLOY_PATH` | `/var/www/whatsapp-service` | Lokasi folder project di VPS |

---

## ☁️ 3. Persiapan di AWS ECR

1. Masuk ke **AWS Management Console** > **Amazon ECR**.
2. Pilih Region yang sama dengan konfigurasi (misal: `ap-southeast-2` Sydney atau `ap-southeast-1` Singapore).
3. Klik **Create repository**:
   - Visibility settings: **Private**
   - Repository name: **`whatsapp-service`**
   - Tag immutability: **Mutable**
   - Klik **Create repository**.
4. Pastikan User IAM (`AWS_ACCESS_KEY_ID`) memiliki policy:
   - `AmazonEC2ContainerRegistryPowerUser` (atau izin `ecr:GetAuthorizationToken`, `ecr:BatchCheckLayerAvailability`, `ecr:PutImage`, dll).

---

## 🖥️ 4. Persiapan di VPS Server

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
PORT=3000
NODE_ENV=production
API_KEY=secret_api_key_whatsapp_tsi

# Telegram dashboard OTP (never commit these secrets)
TELEGRAM_BOT_TOKEN=your-telegram-bot-token
TELEGRAM_CHAT_ID=your-admin-chat-id
DASHBOARD_OTP_TTL_SECONDS=300
DASHBOARD_COOKIE_SECURE=true

# Session directory di container
SESSION_DIR=/app/sessions

# Redis dihubungkan via Docker network internal
REDIS_HOST=redis
REDIS_PORT=6379

# Webhook backend Anda
WEBHOOK_URL=https://api.tsi.id/api/whatsapp/webhook
WEBHOOK_SECRET=secret_webhook_key

# Anti-ban delay
MIN_MESSAGE_DELAY_MS=2000
MAX_MESSAGE_DELAY_MS=4000
ENABLE_TYPING_SIMULATION=true
```

---

## 🛡️ 5. Catatan Penting: Persistensi Sesi WhatsApp

Saat CI/CD melakukan update kode dan me-restart container, sesi login WhatsApp **TIDAK AKAN HILANG / TIDAK LOGOUT**. 

Hal ini karena folder `/app/sessions` di dalam container dimounting secara persisten ke folder `/var/www/whatsapp-service/sessions` di VPS host:
```yaml
volumes:
  - ./sessions:/app/sessions
  - ./uploads:/app/uploads
```
Kredensial Baileys tetap tersimpan aman di host VPS selama Anda tidak menghapus folder `sessions` tersebut.

Dashboard di `/` meminta OTP yang dikirim ke Telegram. Buat bot melalui BotFather, kirim `/start` ke bot dari akun admin, lalu set `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_CHAT_ID` pada `.env` VPS sebelum menjalankan container. Setelah login, halaman `/settings` dapat mengubah Chat ID dan masa berlaku OTP; perubahan memerlukan OTP ulang dan tersimpan di folder `sessions`. Token bot hanya dibaca dari environment, tidak disimpan atau ditampilkan oleh UI. Gunakan `DASHBOARD_COOKIE_SECURE=true` di production yang diakses lewat HTTPS.

---

## 🌐 6. Konfigurasi Caddy Reverse Proxy (Domain & SSL)

Pastikan DNS `wa.atmsehat.co.id` mengarah ke IP publik VPS dan container Caddy bergabung ke Docker network `tsi-network`. Jika Caddy belum terhubung, jalankan sekali di VPS:

```bash
docker network connect tsi-network <nama-container-caddy>
```

Tambahkan konfigurasi berikut ke Caddyfile yang digunakan Caddy:

```caddyfile
wa.atmsehat.co.id {
    import tenant_common

    reverse_proxy whatsapp-service-app:3000 {
        lb_try_duration 5s
        header_up X-Real-IP {remote_host}
    }
}
```

Contoh ini tersedia di [`Caddyfile.example`](./Caddyfile.example). Caddy akan mengurus HTTPS otomatis jika port 80 dan 443 pada VPS dapat diakses dari internet. Aplikasi dan Redis tidak perlu mempublikasikan port ke host; Caddy meneruskan trafik ke aplikasi melalui `tsi-network`.

---

## 🧪 7. Menjalankan CI/CD

Cukup lakukan push ke branch `main`:
```bash
git add .
git commit -m "feat: setup CI/CD pipeline AWS ECR and VPS deployment"
git push origin main
```
Atau jalankan secara manual melalui menu tab **Actions** di GitHub repository > **Deploy WhatsApp Service to AWS ECR & VPS** > **Run workflow**.
