import { Queue, Worker, Job } from 'bullmq';
import { redisConnection } from './redis.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { isFirebaseEnabled } from '../services/firebaseDb.js';
import {
  getReportMeta,
  syncMessageReports,
  type ReportSyncTrigger,
} from '../services/reportService.js';

interface ReportSyncJobData {
  trigger: ReportSyncTrigger;
}

const REPORT_QUEUE_NAME = 'whatsapp-report-scheduler';
const DAILY_SCHEDULER_ID = 'daily-message-report';

export const reportQueue = new Queue<ReportSyncJobData>(REPORT_QUEUE_NAME, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 10000,
    },
    removeOnComplete: {
      count: 100,
    },
    removeOnFail: {
      count: 100,
    },
  },
});

export const reportWorker = new Worker<ReportSyncJobData>(
  REPORT_QUEUE_NAME,
  async (job: Job<ReportSyncJobData>) => {
    const trigger = job.data?.trigger || 'scheduler';
    logger.info({ jobId: job.id, trigger }, 'Running scheduled message report sync');
    return await syncMessageReports(trigger);
  },
  {
    connection: redisConnection,
    concurrency: 1,
  }
);

reportWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, 'Scheduled message report sync completed');
});

reportWorker.on('failed', (job, err) => {
  logger.error(
    { jobId: job?.id, error: err.message },
    'Scheduled message report sync failed'
  );
});

let initialized = false;

export async function initReportScheduler(): Promise<void> {
  if (initialized) return;
  initialized = true;

  try {
    await reportQueue.upsertJobScheduler(
      DAILY_SCHEDULER_ID,
      {
        pattern: config.reports.cron,
        tz: config.reports.timezone,
      },
      {
        name: 'sync-daily-reports',
        data: { trigger: 'scheduler' },
      }
    );

    logger.info(
      {
        schedulerId: DAILY_SCHEDULER_ID,
        cron: config.reports.cron,
        timezone: config.reports.timezone,
      },
      'Daily message report scheduler registered'
    );

    // Sinkronisasi awal saat startup jika belum pernah disinkronkan atau sudah > 12 jam
    if (isFirebaseEnabled()) {
      const meta = await getReportMeta();
      const lastMs = meta.lastSyncedAt ? Date.parse(meta.lastSyncedAt) : 0;
      const isStale = !lastMs || Number.isNaN(lastMs) || Date.now() - lastMs > 12 * 60 * 60 * 1000;
      if (isStale) {
        void syncMessageReports('startup').catch((err) => {
          logger.error(
            { error: err instanceof Error ? err.message : err },
            'Initial startup report sync failed'
          );
        });
      }
    }
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : error },
      'Failed to register daily message report scheduler'
    );
  }
}
