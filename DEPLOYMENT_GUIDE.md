# 🚀 Panduan CI/CD: Laptop → GitHub Actions → VPS

Dokumentasi ini menjelaskan alur kerja otomatisasi **CI/CD (Continuous Integration & Continuous Deployment)** langsung dari **Laptop → GitHub Actions → VPS** menggunakan **SSH + Docker Compose** (tanpa perlu container registry eksternal).

---

## 📌 1. Diagram Alur CI/CD

```text
[Laptop / Developer]
       │
       ▼ (git push origin main)
[GitHub Actions Runner: ubuntu-latest]
  1. Checkout kode sumber dari repository
  2. Setup SSH key ke VPS
  3. Transfer kode terbaru ke VPS via SSH (tanpa menimpa .env, sessions, uploads)
       │
       ▼ (Eksekusi otomatis di dalam VPS via SSH)
[VPS Server]
  4. Build Docker image & jalankan/perbarui container (docker compose -f docker-compose.prod.yml up -d --build)
  5. Health check http://127.0.0.1:3500/api/session/status
  6. Membersihkan image dangling (docker image prune -f)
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

---

## 🌐 5. Konfigurasi Nginx Reverse Proxy (Domain & SSL)

Jika Anda ingin membuka Dashboard dan REST API melalui domain publik (misal: `wa.telehealthindonesia.com`), pasang Nginx di VPS:

```nginx
server {
    server_name wa.telehealthindonesia.com;

    location / {
        proxy_pass http://127.0.0.1:3500;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 90;
    }
}
```
Aktifkan SSL dengan Certbot:
```bash
sudo certbot --nginx -d wa.telehealthindonesia.com
```

---

## 🧪 6. Menjalankan CI/CD

Dari laptop, cukup push ke branch `main`:
```bash
git add .
git commit -m "chore: deploy whatsapp service"
git push origin main
```
Atau jalankan secara manual melalui tab **Actions** di GitHub repository > **Deploy WhatsApp Service to VPS** > **Run workflow**.
