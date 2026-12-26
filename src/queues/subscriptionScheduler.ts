import { Queue, Worker, Job } from 'bullmq';
import { redisConnection } from './redis.js';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { isFirebaseEnabled } from '../services/firebaseDb.js';
import { runSubscriptionMaintenance } from '../services/subscriptionService.js';

interface SubscriptionMaintenanceJobData {
  trigger: 'scheduler' | 'startup';
}

const SUBSCRIPTION_QUEUE_NAME = 'whatsapp-subscription-scheduler';
const MAINTENANCE_SCHEDULER_ID = 'hourly-subscription-maintenance';

export const subscriptionQueue = new Queue<SubscriptionMaintenanceJobData>(
  SUBSCRIPTION_QUEUE_NAME,
  {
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
  }
);

export const subscriptionWorker = new Worker<SubscriptionMaintenanceJobData>(
  SUBSCRIPTION_QUEUE_NAME,
  async (job: Job<SubscriptionMaintenanceJobData>) => {
    const trigger = job.data?.trigger || 'scheduler';
    logger.info({ jobId: job.id, trigger }, 'Running scheduled subscription maintenance');
    return await runSubscriptionMaintenance();
  },
  {
    connection: redisConnection,
    concurrency: 1,
  }
);

subscriptionWorker.on('completed', (job) => {
  logger.info({ jobId: job.id }, 'Scheduled subscription maintenance completed');
});

subscriptionWorker.on('failed', (job, err) => {
  logger.error(
    { jobId: job?.id, error: err.message },
    'Scheduled subscription maintenance failed'
  );
});

let initialized = false;

export async function initSubscriptionScheduler(): Promise<void> {
  if (initialized) return;
  initialized = true;

  try {
    await subscriptionQueue.upsertJobScheduler(
      MAINTENANCE_SCHEDULER_ID,
      {
        pattern: config.subscription.schedulerCron,
        tz: config.reports.timezone,
      },
      {
        name: 'maintain-subscriptions',
        data: { trigger: 'scheduler' },
      }
    );

    logger.info(
      {
        schedulerId: MAINTENANCE_SCHEDULER_ID,
        cron: config.subscription.schedulerCron,
        timezone: config.reports.timezone,
      },
      'Subscription maintenance scheduler registered'
    );

    if (isFirebaseEnabled()) {
      void runSubscriptionMaintenance().catch((err) => {
        logger.error(
          { error: err instanceof Error ? err.message : err },
          'Initial startup subscription maintenance failed'
        );
      });
    }
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : error },
      'Failed to register subscription maintenance scheduler'
    );
  }
}
