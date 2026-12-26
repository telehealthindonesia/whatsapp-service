import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import swaggerUi from 'swagger-ui-express';
import { config } from './config/env.js';
import { logger } from './utils/logger.js';
import { whatsAppCore } from './core/baileys.js';
import { apiKeyAuth } from './middlewares/auth.js';
import { errorHandler } from './middlewares/errorHandler.js';
import routes from './routes/index.js';
import dashboardAuthRoutes from './routes/dashboardAuthRoutes.js';
import publicTarifRoutes from './routes/publicTarifRoutes.js';
import midtransWebhookRoutes from './routes/midtransWebhookRoutes.js';
import { getDashboardSession, hasDashboardSession, isAdminRole } from './services/dashboardAuth.js';
import { hasActiveSubscriptionForUser } from './services/quotaService.js';
import { getMidtransOrigins } from './services/midtransService.js';
import { getSwaggerSpecForRole } from './docs/swagger.js';
import { initReportScheduler } from './queues/reportScheduler.js';
import { initSubscriptionScheduler } from './queues/subscriptionScheduler.js';
import { hydrateSessionOwners } from './services/waSessionService.js';

import crypto from 'node:crypto';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Trust reverse proxy (1 hop, misal Caddy/Nginx) agar req.ip akurat tanpa spoof X-Forwarded-For
app.set('trust proxy', 1);

// Security HTTP headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-XSS-Protection', '0');

  // Content-Security-Policy (kompatibel dengan Google Sign-In, Midtrans Snap, Google Fonts, dan QR data: URI)
  // Menggunakan per-request cryptographic nonce untuk script-src tanpa 'unsafe-inline'
  if (!req.path.startsWith('/api-docs')) {
    const cspNonce = crypto.randomBytes(16).toString('base64');
    res.locals.cspNonce = cspNonce;
    const { snapOrigin, apiOrigin } = getMidtransOrigins();
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        `script-src 'self' 'nonce-${cspNonce}' https://accounts.google.com/gsi/client ${snapOrigin}`,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
        "font-src 'self' https://fonts.gstatic.com",
        `img-src 'self' data: https://*.googleusercontent.com ${snapOrigin}`,
        `connect-src 'self' https://accounts.google.com/gsi/ ${snapOrigin} ${apiOrigin}`,
        `frame-src https://accounts.google.com/gsi/ ${snapOrigin}`,
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    );
  }
  next();
});

// CORS terkontrol (gunakan CORS_ORIGINS di .env untuk whitelist origin cross-domain)
const allowedOrigins = new Set(config.security.corsOrigins);
app.use(
  cors({
    origin(origin, callback) {
      // Request same-origin / server-to-server (tanpa Origin header) selalu diizinkan
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.size > 0) {
        callback(null, allowedOrigins.has(origin));
        return;
      }
      // Jika CORS_ORIGINS kosong: izinkan localhost saat development, tolak cross-origin di production
      const isLocalDevOrigin =
        config.nodeEnv !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      callback(null, isLocalDevOrigin);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Dashboard files (kompatibel saat dev maupun dist)
let publicDir = path.join(__dirname, 'public');
if (!fs.existsSync(publicDir)) {
  publicDir = path.join(process.cwd(), 'src', 'public');
}

// Cache template HTML di production agar injeksi CSP nonce tetap cepat
const htmlTemplateCache = new Map<string, string>();

function sendHtmlWithNonce(res: express.Response, filePath: string): void {
  let html = config.nodeEnv === 'production' ? htmlTemplateCache.get(filePath) : undefined;
  if (html === undefined) {
    html = fs.readFileSync(filePath, 'utf8');
    if (config.nodeEnv === 'production') {
      htmlTemplateCache.set(filePath, html);
    }
  }

  const nonce = typeof res.locals.cspNonce === 'string' ? res.locals.cspNonce : '';
  const rendered = nonce
    ? html.replace(/<script(?=\s|>)/gi, `<script nonce="${nonce}"`)
    : html;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(rendered);
}

app.get('/login', (_req, res) => {
  sendHtmlWithNonce(res, path.join(publicDir, 'login.html'));
});

// Public endpoints (auth, public active tariff catalog, & Midtrans payment webhook)
app.use('/api/auth', dashboardAuthRoutes);
app.use('/api/public/tarif', publicTarifRoutes);
app.use('/api/webhooks/midtrans', midtransWebhookRoutes);
app.use('/api', apiKeyAuth);
app.use('/api', routes);

// OpenAPI JSON spec (otomatis difilter sesuai level role sesi dashboard atau pemilik API Key)
app.get('/api-docs.json', apiKeyAuth, (req, res) => {
  const role = req.dashboardUser?.role ?? req.apiKeyOwnerRole ?? 'viewer';
  res.setHeader('Cache-Control', 'no-store');
  res.json(getSwaggerSpecForRole(role));
});

// Swagger UI (diproteksi sesi login dashboard & memuat spec dinamis sesuai role dari /api-docs.json)
app.use(
  '/api-docs',
  async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!(await hasDashboardSession(req))) {
      res.redirect('/login');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    next();
  },
  swaggerUi.serve,
  swaggerUi.setup(null, {
    customSiteTitle: 'TSI WhatsApp Service - API Docs',
    swaggerOptions: {
      url: '/api-docs.json',
      persistAuthorization: true,
    },
  })
);

async function sendDashboardPage(
  req: express.Request,
  res: express.Response,
  page: string,
  requiredAccess: 'any' | 'admin' | 'super_admin' = 'any',
  requireActiveSubscription = false
): Promise<void> {
  const user = await getDashboardSession(req);
  if (!user) {
    res.redirect('/login');
    return;
  }

  if (requiredAccess === 'super_admin' && user.role !== 'super_admin') {
    res.redirect('/');
    return;
  }

  if (requiredAccess === 'admin' && !isAdminRole(user.role)) {
    res.redirect('/');
    return;
  }

  if (requireActiveSubscription && !(await hasActiveSubscriptionForUser(user))) {
    res.redirect('/subscriptions');
    return;
  }

  sendHtmlWithNonce(res, path.join(publicDir, page));
}

app.get('/', async (req, res) => {
  await sendDashboardPage(req, res, 'index.html', 'any', true);
});

app.get('/settings', async (req, res) => {
  await sendDashboardPage(req, res, 'settings.html', 'super_admin');
});

app.get('/api-keys', async (req, res) => {
  await sendDashboardPage(req, res, 'api-keys.html', 'any', true);
});

app.get('/users', async (req, res) => {
  await sendDashboardPage(req, res, 'users.html', 'admin');
});

app.get('/contacts', async (req, res) => {
  await sendDashboardPage(req, res, 'contacts.html', 'any');
});

app.get('/contacts/groups/:id', async (req, res) => {
  await sendDashboardPage(req, res, 'contact-group-detail.html', 'any');
});

app.get('/broadcast', async (req, res) => {
  await sendDashboardPage(req, res, 'broadcast.html', 'any', true);
});

app.get('/monitoring', async (req, res) => {
  await sendDashboardPage(req, res, 'monitoring.html', 'admin');
});

app.get('/messages', async (req, res) => {
  await sendDashboardPage(req, res, 'messages.html', 'any', true);
});

app.get('/reports', async (req, res) => {
  await sendDashboardPage(req, res, 'reports.html', 'any', true);
});

app.get('/chat', async (req, res) => {
  await sendDashboardPage(req, res, 'chat.html', 'any');
});

app.get('/tarif', async (req, res) => {
  await sendDashboardPage(req, res, 'tarif.html', 'any');
});

app.get('/vouchers', async (req, res) => {
  await sendDashboardPage(req, res, 'vouchers.html', 'super_admin');
});

app.get('/vouchers/:id', async (req, res) => {
  await sendDashboardPage(req, res, 'voucher-detail.html', 'super_admin');
});

app.get('/subscriptions', async (req, res) => {
  await sendDashboardPage(req, res, 'subscriptions.html', 'any');
});

app.get('/admin/subscriptions', async (req, res) => {
  await sendDashboardPage(req, res, 'admin-subscriptions.html', 'super_admin');
});

app.get('/admin/subscriptions/:id', async (req, res) => {
  await sendDashboardPage(req, res, 'admin-subscription-detail.html', 'super_admin');
});

app.get('/subscriptions/:id', async (req, res) => {
  await sendDashboardPage(req, res, 'subscription-detail.html', 'any');
});

app.get('/billing', async (req, res) => {
  await sendDashboardPage(req, res, 'billing.html', 'any');
});

app.get('/invoices/:id', async (req, res) => {
  await sendDashboardPage(req, res, 'invoice-detail.html', 'any');
});

// Prevent direct access to dashboard HTML and static files without a session.
app.use(async (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next();
    return;
  }

  // Blokir akses langsung ke file *.html agar proteksi role & langganan pada route eksplisit tidak bisa dilewati
  if (req.path.toLowerCase().endsWith('.html')) {
    res.status(404).send('Not Found');
    return;
  }

  const user = await getDashboardSession(req);
  if (!user) {
    res.redirect('/login');
    return;
  }

  express.static(publicDir)(req, res, next);
});

app.use(errorHandler);

// Inisialisasi server & Baileys
const server = app.listen(config.port, async () => {
  logger.info(`===============================================`);
  logger.info(`🚀 TSI WhatsApp Service running on port ${config.port}`);
  logger.info(`🌐 Dashboard: http://localhost:${config.port}/login`);
  logger.info(`📚 Swagger Docs: http://localhost:${config.port}/api-docs`);
  logger.info(`===============================================`);

  if (config.nodeEnv === 'production') {
    const insecureDefaults: string[] = [];
    if (config.dashboard.password === 'admin123') {
      insecureDefaults.push('DASHBOARD_PASSWORD masih menggunakan default "admin123"');
    }
    if (config.apiKey === 'secret_api_key_whatsapp_tsi') {
      insecureDefaults.push('API_KEY masih menggunakan default "secret_api_key_whatsapp_tsi"');
    }
    if (insecureDefaults.length > 0) {
      logger.fatal(
        { issues: insecureDefaults },
        'SECURITY FATAL: Menolak start di production karena kredensial default masih digunakan. Segera perbarui di .env!'
      );
      process.exit(1);
    }
    if (!config.dashboard.cookieSecure) {
      logger.warn('SECURITY WARNING: DASHBOARD_COOKIE_SECURE=false di production. Aktifkan true saat berjalan di balik HTTPS.');
    }
    if (!config.redis.password) {
      logger.warn('SECURITY WARNING: REDIS_PASSWORD kosong di production. Disarankan mengisi password Redis di .env.');
    }
    if (!config.chat.encryptionKey) {
      logger.warn('SECURITY WARNING: CHAT_ENCRYPTION_KEY kosong di production. Disarankan mengisi key acak khusus di .env.');
    }
  }

  await hydrateSessionOwners();
  await whatsAppCore.initAll();
  await initReportScheduler();
  await initSubscriptionScheduler();
});

// Graceful shutdown
let isShuttingDown = false;
async function gracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, 'Received termination signal. Closing service gracefully...');

  // Pastikan semua socket WhatsApp ditutup rapi & creds.json selesai ditulis (tanpa logout)
  try {
    await Promise.race([
      whatsAppCore.shutdownAll(),
      new Promise((resolve) => setTimeout(resolve, config.baileys.shutdownTimeoutMs)),
    ]);
  } catch (err) {
    logger.error({ err }, 'Error while shutting down WhatsApp sessions');
  }

  server.close(() => {
    logger.info('HTTP server closed.');
    process.exit(0);
  });

  // Fallback jika ada koneksi HTTP keep-alive yang menggantung
  setTimeout(() => {
    logger.warn('Forcing process exit after shutdown timeout.');
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('unhandledRejection', (reason: any) => {
  logger.error({ reason: reason?.message || reason }, 'Unhandled Rejection');
});

process.on('uncaughtException', (err) => {
  logger.error({ error: err.message, stack: err.stack }, 'Uncaught Exception');
});
