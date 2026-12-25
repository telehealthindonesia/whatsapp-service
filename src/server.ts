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
import { hasDashboardSession } from './services/dashboardAuth.js';
import { swaggerSpec } from './docs/swagger.js';

import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// Middlewares dasar
app.use(cors());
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
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!hasDashboardSession(req)) {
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

function sendDashboardPage(req: express.Request, res: express.Response, page: string): void {
  if (!hasDashboardSession(req)) {
    res.redirect('/login');
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(publicDir, page));
}

app.get('/', (req, res) => {
  sendDashboardPage(req, res, 'index.html');
});

app.get('/settings', (req, res) => {
  sendDashboardPage(req, res, 'settings.html');
});

app.get('/api-keys', (req, res) => {
  sendDashboardPage(req, res, 'api-keys.html');
});

// Prevent direct access to dashboard HTML and static files without a session.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next();
    return;
  }

  if (!hasDashboardSession(req)) {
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

  await whatsAppCore.init();
});

// Graceful shutdown
async function gracefulShutdown(signal: string) {
  logger.info({ signal }, 'Received termination signal. Closing service gracefully...');
  server.close(async () => {
    logger.info('HTTP server closed.');
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('unhandledRejection', (reason: any) => {
  logger.error({ reason: reason?.message || reason }, 'Unhandled Rejection');
});

process.on('uncaughtException', (err) => {
  logger.error({ error: err.message, stack: err.stack }, 'Uncaught Exception');
});
