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
import { getDashboardSession, hasDashboardSession, isAdminRole } from './services/dashboardAuth.js';
import { swaggerSpec } from './docs/swagger.js';
import { initReportScheduler } from './queues/reportScheduler.js';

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

  // Content-Security-Policy (kompatibel dengan Google Sign-In, Google Fonts, dan QR data: URI)
  if (!req.path.startsWith('/api-docs')) {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https://*.googleusercontent.com",
        "connect-src 'self' https://accounts.google.com/gsi/",
        "frame-src https://accounts.google.com/gsi/",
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

app.get('/login', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(publicDir, 'login.html'));
});

// OTP endpoints are public; all other API routes require a dashboard session or API key.
app.use('/api/auth', dashboardAuthRoutes);
app.use('/api', apiKeyAuth);
app.use('/api', routes);

// OpenAPI JSON spec (dapat diakses dengan sesi dashboard atau API Key)
app.get('/api-docs.json', apiKeyAuth, (_req, res) => {
  res.json(swaggerSpec);
});

// Swagger UI (diproteksi sesi login dashboard)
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
  swaggerUi.setup(swaggerSpec, {
    customSiteTitle: 'TSI WhatsApp Service - API Docs',
    swaggerOptions: {
      persistAuthorization: true,
    },
  })
);

async function sendDashboardPage(
  req: express.Request,
  res: express.Response,
  page: string,
  requiredAccess: 'any' | 'admin' | 'super_admin' = 'any'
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

  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(publicDir, page));
}

app.get('/', async (req, res) => {
  await sendDashboardPage(req, res, 'index.html', 'any');
});

app.get('/settings', async (req, res) => {
  await sendDashboardPage(req, res, 'settings.html', 'super_admin');
});

app.get('/api-keys', async (req, res) => {
  await sendDashboardPage(req, res, 'api-keys.html', 'any');
});

app.get('/users', async (req, res) => {
  await sendDashboardPage(req, res, 'users.html', 'admin');
});

app.get('/contacts', async (req, res) => {
  await sendDashboardPage(req, res, 'contacts.html', 'any');
});

app.get('/broadcast', async (req, res) => {
  await sendDashboardPage(req, res, 'broadcast.html', 'any');
});

app.get('/monitoring', async (req, res) => {
  await sendDashboardPage(req, res, 'monitoring.html', 'admin');
});

app.get('/messages', async (req, res) => {
  await sendDashboardPage(req, res, 'messages.html', 'any');
});

app.get('/reports', async (req, res) => {
  await sendDashboardPage(req, res, 'reports.html', 'any');
});

app.get('/chat', async (req, res) => {
  await sendDashboardPage(req, res, 'chat.html', 'any');
});

// Prevent direct access to dashboard HTML and static files without a session.
app.use(async (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next();
    return;
  }

  if (!(await hasDashboardSession(req))) {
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
    if (config.dashboard.password === 'admin123') {
      logger.warn('SECURITY WARNING: DASHBOARD_PASSWORD masih menggunakan default "admin123". Segera ganti di .env!');
    }
    if (!config.dashboard.cookieSecure) {
      logger.warn('SECURITY WARNING: DASHBOARD_COOKIE_SECURE=false di production. Aktifkan true saat berjalan di balik HTTPS.');
    }
    if (!config.redis.password) {
      logger.warn('SECURITY WARNING: REDIS_PASSWORD kosong di production. Disarankan mengisi password Redis di .env.');
    }
  }

  await whatsAppCore.initAll();
  await initReportScheduler();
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
      new Promise((resolve) => setTimeout(resolve, 6000)),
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
