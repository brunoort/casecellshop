/**
 * Checkout queue — BullMQ backed by Redis.
 *
 * Design decisions:
 *   - Message published AFTER order is persisted in DB (prevents ghost orders)
 *   - Outbox pattern is the production recommendation; here we simplify to
 *     a direct publish since we have no real DB transaction boundary.
 *   - DLQ implemented via BullMQ's "failed" job queue.
 *   - Retry with exponential backoff + jitter (avoids thundering herd).
 *   - traceId propagated via job data so worker can continue the distributed trace.
 */

import { Queue, QueueEvents } from 'bullmq';
import { getBullMQRedisClient } from '../cache/redis';
import { logger } from '../logger';
import { config } from '../config';
import { queueMessagesPublishedTotal, queueDepth, queueDlqDepth } from '../metrics';

export interface CheckoutJobData {
  orderId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  correlationId: string;
  traceId: string;       // propagate trace context across async boundary
  attempt?: number;
}

let checkoutQueue: Queue<CheckoutJobData> | null = null;

export function getCheckoutQueue(): Queue<CheckoutJobData> {
  if (!checkoutQueue) {
    checkoutQueue = new Queue<CheckoutJobData>('checkout', {
      connection: getBullMQRedisClient(),
      defaultJobOptions: {
        attempts: config.checkout.maxRetries,
        backoff: {
          type: 'exponential',
          delay: config.checkout.retryDelayMs,
          // Result: 1s, 2s, 4s, 8s, 16s (with jitter applied by BullMQ)
        },
        removeOnComplete: { count: 1000 },
        removeOnFail: false,  // keep failed jobs in DLQ for inspection
      },
    });

    logger.info({ action: 'queue.init', queue: 'checkout' }, 'Checkout queue initialized');
  }
  return checkoutQueue;
}

export async function publishCheckoutJob(data: CheckoutJobData): Promise<string> {
  const queue = getCheckoutQueue();

  const job = await queue.add('process-checkout', data, {
    jobId: `checkout:${data.orderId}`,  // idempotent job ID — prevents duplicates on retry
  });

  queueMessagesPublishedTotal.inc();

  logger.info(
    {
      action: 'queue.publish',
      queue: 'checkout',
      jobId: job.id,
      orderId: data.orderId,
      correlationId: data.correlationId,
    },
    'Checkout job published to queue'
  );

  return job.id ?? data.orderId;
}

export async function getQueueStats(): Promise<{
  waiting: number;
  active: number;
  failed: number;
  completed: number;
}> {
  const queue = getCheckoutQueue();
  const [waiting, active, failed, completed] = await Promise.all([
    queue.getWaitingCount(),
    queue.getActiveCount(),
    queue.getFailedCount(),
    queue.getCompletedCount(),
  ]);

  // Update gauges for metrics
  queueDepth.set(waiting + active);
  queueDlqDepth.set(failed);

  return { waiting, active, failed, completed };
}

export async function closeCheckoutQueue(): Promise<void> {
  if (checkoutQueue) {
    await checkoutQueue.close();
    checkoutQueue = null;
  }
}
