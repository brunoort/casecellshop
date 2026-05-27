import { Router, Request, Response } from 'express';
import { orderRepository } from '../db/inMemory';
import { logger } from '../logger';
import { getQueueStats } from '../queue/checkoutQueue';

const router = Router();

/**
 * GET /orders/:orderId/status
 *
 * Polls the current status of a checkout order.
 * Status transitions: pending → processing → confirmed | failed
 *
 * OpenAPI: see openapi.yaml#/paths/~1orders~1{orderId}~1status
 */
router.get('/:orderId/status', async (req: Request, res: Response) => {
  const { orderId } = req.params;
  const log = logger.child({
    action: 'GET /orders/:orderId/status',
    orderId,
    correlationId: req.correlationId,
    requestId: req.requestId,
  });

  const order = orderRepository.findById(orderId);

  if (!order) {
    log.warn({ orderId }, 'Order not found');
    res.status(404).json({
      type: 'https://casecellshop.com/errors/not-found',
      title: 'Order Not Found',
      status: 404,
      detail: `Order ${orderId} not found`,
      instance: req.path,
      correlationId: req.correlationId,
    });
    return;
  }

  log.info({ orderId, status: order.status }, 'Order status fetched');

  res.status(200).json({
    orderId: order.id,
    status: order.status,
    productId: order.productId,
    quantity: order.quantity,
    totalPrice: order.totalPrice,
    erpReference: order.erpReference ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    correlationId: req.correlationId,
  });
});

/**
 * GET /orders/queue/stats — internal endpoint for queue health
 * In production this would be protected behind admin auth.
 */
router.get('/queue/stats', async (req: Request, res: Response) => {
  try {
    const stats = await getQueueStats();
    res.status(200).json({ queue: 'checkout', ...stats });
  } catch (err) {
    res.status(503).json({ error: 'Queue stats unavailable' });
  }
});

export { router as ordersRouter };
