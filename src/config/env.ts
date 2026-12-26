import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const nodeEnv = process.env.NODE_ENV || 'development';

export const config = {
  port: parseInt(process.env.PORT || '3500', 10),
  nodeEnv,
  apiKey: process.env.API_KEY || 'secret_api_key_whatsapp_tsi',
  sessionDir: path.resolve(process.env.SESSION_DIR || './sessions'),

  dashboard: {
    username: (process.env.DASHBOARD_USERNAME || 'admin').trim(),
    password: process.env.DASHBOARD_PASSWORD || 'admin123',
    cookieSecure:
      process.env.DASHBOARD_COOKIE_SECURE === undefined
        ? nodeEnv === 'production'
        : process.env.DASHBOARD_COOKIE_SECURE === 'true',
  },

  google: {
    clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    autoRegisterPending: process.env.GOOGLE_AUTO_REGISTER === 'true',
  },

  redis: {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: parseInt(process.env.REDIS_PORT || '6500', 10),
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB || '0', 10),
  },

  webhook: {
    url: process.env.WEBHOOK_URL || '',
    secret: process.env.WEBHOOK_SECRET || '',
  },

  antiBan: {
    minDelayMs: parseInt(process.env.MIN_MESSAGE_DELAY_MS || '2000', 10),
    maxDelayMs: parseInt(process.env.MAX_MESSAGE_DELAY_MS || '4000', 10),
    enableTypingSimulation: process.env.ENABLE_TYPING_SIMULATION !== 'false',
  },

  baileys: {
    initBatchSize: Math.min(
      50,
      Math.max(1, parseInt(process.env.WA_INIT_BATCH_SIZE || '8', 10) || 8)
    ),
    initBatchDelayMs: Math.min(
      30000,
      Math.max(0, parseInt(process.env.WA_INIT_BATCH_DELAY_MS || '1500', 10) || 1500)
    ),
    versionCacheTtlMs: Math.max(
      60000,
      parseInt(process.env.WA_VERSION_CACHE_TTL_MS || String(6 * 60 * 60 * 1000), 10) ||
        6 * 60 * 60 * 1000
    ),
    shutdownTimeoutMs: Math.min(
      120000,
      Math.max(3000, parseInt(process.env.WA_SHUTDOWN_TIMEOUT_MS || '25000', 10) || 25000)
    ),
  },

  queues: {
    messageWorkerConcurrency: Math.min(
      200,
      Math.max(1, parseInt(process.env.MESSAGE_WORKER_CONCURRENCY || '30', 10) || 30)
    ),
    webhookWorkerConcurrency: Math.min(
      200,
      Math.max(1, parseInt(process.env.WEBHOOK_WORKER_CONCURRENCY || '20', 10) || 20)
    ),
  },

  rateLimit: {
    apiKeyMaxRequests: parseInt(process.env.API_KEY_RATE_LIMIT_MAX || '60', 10),
    apiKeyWindowSeconds: parseInt(process.env.API_KEY_RATE_LIMIT_WINDOW_SEC || '60', 10),
  },

  security: {
    corsOrigins: (process.env.CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    allowQueryApiKey:
      process.env.ALLOW_QUERY_API_KEY === undefined
        ? nodeEnv !== 'production'
        : process.env.ALLOW_QUERY_API_KEY === 'true',
  },

  firebase: {
    databaseUrl: (process.env.FIREBASE_DATABASE_URL || '').trim(),
    projectId: (process.env.FIREBASE_PROJECT_ID || '').trim(),
    clientEmail: (process.env.FIREBASE_CLIENT_EMAIL || '').trim(),
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    serviceAccountPath: (process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '').trim(),
  },

  reports: {
    cron: (process.env.REPORT_CRON || '5 0 * * *').trim(),
    timezone: (process.env.REPORT_TIMEZONE || 'Asia/Jakarta').trim(),
  },

  chat: {
    encryptionKey: (process.env.CHAT_ENCRYPTION_KEY || '').trim(),
  },

  subscription: {
    contactWa: (process.env.SUBSCRIPTION_CONTACT_WA || '').replace(/\D+/g, ''),
    enforcementEnabled: process.env.SUBSCRIPTION_ENFORCEMENT_ENABLED !== 'false',
    invoiceExpiryHours: Math.min(
      168,
      Math.max(1, parseInt(process.env.INVOICE_EXPIRY_HOURS || '24', 10) || 24)
    ),
    schedulerCron: (process.env.SUBSCRIPTION_SCHEDULER_CRON || '0 * * * *').trim(),
    notifySessionUserId: (process.env.SUBSCRIPTION_NOTIFY_SESSION_USER_ID || 'super_admin').trim(),
    appBaseUrl: (process.env.APP_BASE_URL || `http://localhost:${parseInt(process.env.PORT || '3500', 10)}`)
      .trim()
      .replace(/\/+$/, ''),
  },

  midtrans: {
    isProduction: process.env.MIDTRANS_IS_PRODUCTION === 'true',
    serverKey: (process.env.MIDTRANS_SERVER_KEY || '').trim(),
    clientKey: (process.env.MIDTRANS_CLIENT_KEY || '').trim(),
    merchantId: (process.env.MIDTRANS_MERCHANT_ID || '').trim(),
    notificationUrl: (process.env.MIDTRANS_NOTIFICATION_URL || '').trim(),
  },
};
