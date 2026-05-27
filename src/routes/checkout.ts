import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import {
  orderRepository,
  productRepository,
  stockRepository,
  idempotencyRepository,
} from '../db/inMemory';
import { publishCheckoutJob } from '../queue/checkoutQueue';
import { logger } from '../logger';
import { withSpan } from '../tracing/tracer';
import {
  checkoutCreatedTotal,
  checkoutFailedTotal,
  stockOversellPreventedTotal,
} from '../metrics';

const router = Router();

// ─── Schema validation ────────────────────────────────────────────────────────

const checkoutBodySchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive().max(100),
  userId: z.string().optional(),
});

/**
 * POST /checkout
 *
 * Initiates an async checkout. Steps:
 *   1. Validate input (Zod)
 *   2. Idempotency check (header Idempotency-Key)
 *   3. Verify product exists
 *   4. Atomic stock decrement (prevents overselling)
 *   5. Persist order (status: pending)
 *   6. Publish to queue (Outbox-lite: publish immediately after DB write)
 *   7. Return 202 Accepted with orderId
 *
 * Returns 409 if insufficient stock, 422 if invalid payload, 202 on success.
 * OpenAPI: see openapi.yaml#/paths/~1checkout
 */
router.post('/', async (req: Request, res: Response) => {
  const log = logger.child({
    action: 'POST /checkout',
    correlationId: req.correlationId,
    requestId: req.requestId,
  });

  const traceId = uuidv4(); // In production: extract from OpenTelemetry context

  await withSpan('http.POST /checkout', async (span) => {
    span.setAttribute('correlationId', req.correlationId);

    // ── 1. Input validation ─────────────────────────────────────────────────
    const parsed = checkoutBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        type: 'https://casecellshop.com/errors/validation-error',
        title: 'Validation Error',
        status: 422,
        detail: 'Invalid request body',
        errors: parsed.error.flatten().fieldErrors,
        instance: req.path,
        correlationId: req.correlationId,
      });
      return;
    }
    const { productId, quantity, userId } = parsed.data;
    log.info({ productId, quantity, userId }, 'Checkout initiated');

    // ── 2. Idempotency check ────────────────────────────────────────────────
    await withSpan('idempotency.check', async (idSpan) => {
      const idempotencyKey = req.headers['idempotency-key'] as string | undefined;
      if (idempotencyKey) {
        idSpan.setAttribute('key', idempotencyKey);
        const existing = idempotencyRepository.find(idempotencyKey);
        if (existing) {
          idSpan.setAttribute('found', true);
          log.info({ idempotencyKey, orderId: existing.orderId }, 'Idempotent request — returning existing order');
          const order = orderRepository.findById(existing.orderId);
          res.status(200).json({
            orderId: existing.orderId,
            status: order?.status ?? 'pending',
            idempotent: true,
            correlationId: req.correlationId,
          });
          return; // early return from span fn — response already sent
        }
        idSpan.setAttribute('found', false);
      }
    });

    // If response already sent by idempotency branch
    if (res.headersSent) return;

    // ── 3. Product validation ───────────────────────────────────────────────
    const product = productRepository.findById(productId);
    if (!product) {
      checkoutFailedTotal.inc({ reason: 'product_not_found' });
      res.status(404).json({
        type: 'https://casecellshop.com/errors/not-found',
        title: 'Product Not Found',
        status: 404,
        detail: `Product ${productId} does not exist`,
        instance: req.path,
        correlationId: req.correlationId,
      });
      return;
    }

    // ── 4. Atomic stock decrement ───────────────────────────────────────────
    let stockReserved = false;
    await withSpan('stock.atomic_reserve', async (stockSpan) => {
      stockSpan.setAttribute('productId', productId);
      stockSpan.setAttribute('quantity', quantity);

      stockReserved = stockRepository.atomicDecrement(productId, quantity);
      stockSpan.setAttribute('success', stockReserved);

      if (!stockReserved) {
        stockOversellPreventedTotal.inc({ product_id: productId });
        log.warn({ productId, quantity, action: 'stock.oversell.prevented' }, 'Insufficient stock — oversell prevented');
      }
    });

    if (!stockReserved) {
      checkoutFailedTotal.inc({ reason: 'insufficient_stock' });
      const stockEntry = stockRepository.findByProductId(productId);
      res.status(409).json({
        type: 'https://casecellshop.com/errors/insufficient-stock',
        title: 'Insufficient Stock',
        status: 409,
        detail: `Only ${stockEntry?.quantity ?? 0} unit(s) available for product ${productId}`,
        instance: req.path,
        correlationId: req.correlationId,
      });
      return;
    }

    // ── 5. Persist order ────────────────────────────────────────────────────
    let orderId: string;
    await withSpan('order.create', async (orderSpan) => {
      const order = orderRepository.create({
        productId,
        quantity,
        unitPrice: product.price,
        totalPrice: product.price * quantity,
        status: 'pending',
        userId,
      });
      orderId = order.id;
      orderSpan.setAttribute('orderId', order.id);

      // Save idempotency record if key provided
      const idempotencyKey = req.headers['idempotency-key'] as string | undefined;
      if (idempotencyKey) {
        idempotencyRepository.save(idempotencyKey, order.id);
      }

      log.info({ orderId: order.id, status: 'pending' }, 'Order created');
    });

    // ── 6. Publish to queue ─────────────────────────────────────────────────
    await withSpan('queue.publish', async (queueSpan) => {
      await publishCheckoutJob({
        orderId: orderId!,
        productId,
        quantity,
        unitPrice: product.price,
        correlationId: req.correlationId,
        traceId,
      });
      queueSpan.setAttribute('orderId', orderId!);
      queueSpan.setAttribute('queue', 'checkout');
    });

    checkoutCreatedTotal.inc();

    // ── 7. Return 202 Accepted ──────────────────────────────────────────────
    log.info({ orderId: orderId! }, 'Checkout accepted — processing asynchronously');

    res.status(202).json({
      orderId: orderId!,
      status: 'pending',
      estimatedProcessingTimeMs: 30_000,
      statusUrl: `/orders/${orderId!}/status`,
      correlationId: req.correlationId,
    });
  });
});

export { router as checkoutRouter };
