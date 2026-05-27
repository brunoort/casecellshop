import { Router, Request, Response } from 'express';
import { getCachedProducts } from '../cache/productCache';
import { logger } from '../logger';
import { withSpan } from '../tracing/tracer';

const router = Router();

/**
 * GET /products
 *
 * Returns the product catalog using a two-level cache (L1 in-process + L2 Redis).
 * Falls back to stale data if ERP is unavailable.
 *
 * Response headers:
 *   X-Cache: HIT | MISS | STALE
 *   X-Cache-Level: l1 | l2 | miss | stale
 *   X-Correlation-Id: <id>
 *
 * OpenAPI: see openapi.yaml#/paths/~1products
 */
router.get('/', async (req: Request, res: Response) => {
  const log = logger.child({
    action: 'GET /products',
    correlationId: req.correlationId,
    requestId: req.requestId,
  });

  await withSpan('http.GET /products', async (span) => {
    span.setAttribute('correlationId', req.correlationId);

    try {
      const { products, cacheHit, cacheLevel } = await getCachedProducts();

      span.setAttribute('cache.hit', cacheHit);
      span.setAttribute('cache.level', cacheLevel);
      span.setAttribute('products.count', products.length);

      // Add price and availability view
      const response = products.map(p => ({
        id: p.id,
        name: p.name,
        description: p.description,
        price: p.price,
        priceFormatted: (p.price / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
        imageUrl: p.imageUrl,
        categoryId: p.categoryId,
        inStock: true, // simplified: real impl would join with stock table
      }));

      res.setHeader('X-Cache', cacheHit ? 'HIT' : cacheLevel === 'stale' ? 'STALE' : 'MISS');
      res.setHeader('X-Cache-Level', cacheLevel);

      if (cacheLevel === 'stale') {
        res.setHeader('X-Cache-Fallback', 'true');
        log.warn({ cacheLevel }, 'Serving stale product data — ERP may be unavailable');
      }

      log.info({ cacheHit, cacheLevel, productCount: products.length }, 'Products returned');

      res.status(200).json({
        data: response,
        meta: {
          count: response.length,
          cacheHit,
          cacheLevel,
          correlationId: req.correlationId,
        },
      });
    } catch (err) {
      span.setStatus('error', (err as Error).message);
      log.error({ err }, 'Failed to fetch products');

      res.status(503).json({
        type: 'https://casecellshop.com/errors/service-unavailable',
        title: 'Service Unavailable',
        status: 503,
        detail: 'Product catalog temporarily unavailable. Please try again.',
        instance: req.path,
        correlationId: req.correlationId,
      });
    }
  });
});

export { router as productsRouter };
