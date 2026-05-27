/**
 * Checkout worker — consumes jobs from the checkout queue and calls the ERP.
 *
 * Responsibilities:
 *   1. Deduplication: verify job hasn't already been processed (idempotency)
 *   2. ERP call: simulate sending the order to the ERP for billing
 *   3. Order status update: mark order as confirmed or failed
 *   4. Stock restore: on permanent failure, restore reserved stock
 *   5. DLQ handling: after maxRetries, BullMQ moves job to failed state
 *   6. Distributed trace: continue the trace started in the HTTP handler
 *
 * Simplification: ERP call is simulated. In production, this would be an HTTP
 * POST to the ERP REST API with proper circuit breaker (opossum) and timeout.
 */

import { Worker, Job } from 'bullmq';
import { getBullMQRedisClient } from '../cache/redis';
import { logger } from '../logger';
import { config } from '../config';
import { orderRepository, stockRepository } from '../db/inMemory';
import type { CheckoutJobData } from '../queue/checkoutQueue';
import {
  checkoutCompletedTotal,
  checkoutFailedTotal,
  queueProcessingDurationMs,
  queueDlqMessagesTotal,
  erpCallsTotal,
  erpLatencyMs,
} from '../metrics';
import { withSpan } from '../tracing/tracer';

// Set of job IDs already processed — prevents duplicate processing on retry
const processedJobs = new Set<string>();

async function sendToErp(data: CheckoutJobData): Promise<string> {
  const start = Date.now();

  // Simulate ERP call: 100-500ms, 10% failure on first attempt, 2% on subsequent
  const failRate = (data.attempt ?? 1) === 1 ? 0.1 : 0.02;
  const delay = 100 + Math.random() * 400;
  await new Promise(resolve => setTimeout(resolve, delay));

  if (Math.random() < failRate) {
    erpCallsTotal.inc({ operation: 'createOrder', status: 'error' });
    erpLatencyMs.observe({ operation: 'createOrder' }, Date.now() - start);
    throw new Error('ERP API error: 503 Service Unavailable');
  }

  erpCallsTotal.inc({ operation: 'createOrder', status: 'success' });
  erpLatencyMs.observe({ operation: 'createOrder' }, Date.now() - start);

  return `ERP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

async function processCheckout(job: Job<CheckoutJobData>): Promise<void> {
  const { orderId, productId, quantity, correlationId, traceId } = job.data;
  const log = logger.child({ orderId, correlationId, traceId, action: 'worker.checkout' });
  const start = Date.now();

  // ── Idempotency check ─────────────────────────────────────────────────────
  if (processedJobs.has(job.id ?? orderId)) {
    log.warn({ jobId: job.id }, 'Duplicate job detected — skipping (idempotency)');
    return;
  }

  log.info({ jobId: job.id, attempt: job.attemptsMade + 1 }, 'Processing checkout job');

  await withSpan(`worker.checkout.process`, async (span) => {
    span.setAttribute('orderId', orderId);
    span.setAttribute('productId', productId);
    span.setAttribute('attempt', job.attemptsMade + 1);

    // Update order to processing
    orderRepository.updateStatus(orderId, 'processing');

    // ── ERP call ───────────────────────────────────────────────────────────
    const erpRef = await withSpan('erp.api.createOrder', async (erpSpan) => {
      erpSpan.setAttribute('orderId', orderId);
      return await sendToErp({ ...job.data, attempt: job.attemptsMade + 1 });
    }, span);

    // ── Confirm order ──────────────────────────────────────────────────────
    orderRepository.updateStatus(orderId, 'confirmed', erpRef);
    processedJobs.add(job.id ?? orderId);

    checkoutCompletedTotal.inc();
    queueProcessingDurationMs.observe({ status: 'success' }, Date.now() - start);

    log.info({ erpReference: erpRef, duration_ms: Date.now() - start }, 'Checkout confirmed by ERP');
  });
}

async function handleJobFailed(job: Job<CheckoutJobData> | undefined, err: Error): Promise<void> {
  if (!job) return;
  const { orderId, productId, quantity, correlationId } = job.data;
  const log = logger.child({ orderId, correlationId, action: 'worker.checkout.failed' });

  const isPermanentFailure = job.attemptsMade >= config.checkout.maxRetries;

  if (isPermanentFailure) {
    // Permanent failure — move to DLQ (BullMQ handles this automatically)
    // Restore stock to prevent permanent oversell on permanent ERP failure
    stockRepository.restore(productId, quantity);
    orderRepository.updateStatus(orderId, 'failed');

    checkoutFailedTotal.inc({ reason: 'max_retries_exceeded' });
    queueDlqMessagesTotal.inc({ reason: 'erp_unavailable' });
    queueProcessingDurationMs.observe({ status: 'failed' }, Date.now());

    log.error(
      { err: err.message, attempts: job.attemptsMade, jobId: job.id },
      'Checkout permanently failed — moved to DLQ, stock restored'
    );
  } else {
    checkoutFailedTotal.inc({ reason: 'temporary_erp_error' });
    log.warn(
      { err: err.message, attempt: job.attemptsMade + 1, maxRetries: config.checkout.maxRetries },
      'Checkout job failed — will retry'
    );
  }
}

let worker: Worker<CheckoutJobData> | null = null;

export function startCheckoutWorker(): Worker<CheckoutJobData> {
  if (worker) return worker;

  worker = new Worker<CheckoutJobData>(
    'checkout',
    processCheckout,
    {
      connection: getBullMQRedisClient(),
      concurrency: config.checkout.queueConcurrency,
    }
  );

  worker.on('completed', (job) => {
    logger.debug({ jobId: job.id, action: 'worker.job.completed' }, 'Job completed');
  });

  worker.on('failed', (job, err) => {
    handleJobFailed(job, err).catch(e =>
      logger.error({ err: e }, 'Error in job failed handler')
    );
  });

  worker.on('error', (err) => {
    logger.error({ err, action: 'worker.error' }, 'Worker error');
  });

  logger.info(
    { action: 'worker.start', concurrency: config.checkout.queueConcurrency },
    'Checkout worker started'
  );

  return worker;
}

export async function stopCheckoutWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
    logger.info({ action: 'worker.stop' }, 'Checkout worker stopped');
  }
}
