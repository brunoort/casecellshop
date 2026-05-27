/**
 * CaseCellShop Backend — Entry point
 *
 * Bootstraps: Express app, Redis connection, BullMQ worker, graceful shutdown.
 */

import express from 'express';
import path from 'path';
import fs from 'fs';
import { config } from './config';
import { logger } from './logger';
import { correlationIdMiddleware } from './middleware/correlationId';
import { requestLoggerMiddleware } from './middleware/requestLogger';
import { productsRouter } from './routes/products';
import { checkoutRouter } from './routes/checkout';
import { ordersRouter } from './routes/orders';
import { getRedisClient, closeRedisClient } from './cache/redis';
import { closeCheckoutQueue } from './queue/checkoutQueue';
import { startCheckoutWorker, stopCheckoutWorker } from './workers/checkoutWorker';
import { registry } from './metrics';

const app = express();

// ─── Middleware ───────────────────────────────────────────────────────────────

app.use(express.json());
app.use(correlationIdMiddleware);
app.use(requestLoggerMiddleware);

// ─── Routes ───────────────────────────────────────────────────────────────────

app.use('/products', productsRouter);
app.use('/checkout', checkoutRouter);
app.use('/orders', ordersRouter);

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', version: process.env.npm_package_version ?? '1.0.0' });
});

// Serve raw openapi.yaml so Swagger UI can load it
app.get('/openapi.yaml', (_req, res) => {
  const yamlPath = path.join(__dirname, '../openapi.yaml');
  res.setHeader('Content-Type', 'text/yaml');
  res.send(fs.readFileSync(yamlPath, 'utf-8'));
});

// Swagger UI via CDN — zero dependências extras
app.get('/docs', (_req, res) => {
  const port = config.port;
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CaseCellShop API — Docs</title>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui.min.css" />
  <style>
    body { margin: 0; }
    .swagger-ui .topbar { background-color: #1F4E79; }
    .swagger-ui .topbar .download-url-wrapper { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-bundle.min.js"></script>
  <script>
    SwaggerUIBundle({
      url: '/openapi.yaml',
      dom_id: '#swagger-ui',
      presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
      layout: 'BaseLayout',
      deepLinking: true,
      tryItOutEnabled: true,
    });
  </script>
</body>
</html>`);
});

// Prometheus metrics endpoint
app.get('/metrics', async (_req, res) => {
  res.set('Content-Type', registry.contentType);
  res.end(await registry.metrics());
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({
    type: 'https://casecellshop.com/errors/not-found',
    title: 'Not Found',
    status: 404,
    detail: 'The requested resource was not found',
  });
});

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function bootstrap(): Promise<void> {
  // Connect Redis
  const redis = getRedisClient();
  await redis.connect();
  logger.info({ action: 'startup.redis' }, 'Redis connected');

  // Start checkout worker
  startCheckoutWorker();
  logger.info({ action: 'startup.worker' }, 'Checkout worker started');

  // Start HTTP server
  const server = app.listen(config.port, () => {
    logger.info(
      { action: 'startup.server', port: config.port, env: config.env },
      `CaseCellShop API listening on port ${config.port}`
    );
  });

  // ─── Graceful shutdown ──────────────────────────────────────────────────────

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ action: 'shutdown.init', signal }, 'Shutdown signal received');

    server.close(async () => {
      logger.info({ action: 'shutdown.http' }, 'HTTP server closed');

      await stopCheckoutWorker();
      logger.info({ action: 'shutdown.worker' }, 'Worker stopped');

      await closeCheckoutQueue();
      logger.info({ action: 'shutdown.queue' }, 'Queue closed');

      await closeRedisClient();
      logger.info({ action: 'shutdown.redis' }, 'Redis disconnected');

      logger.info({ action: 'shutdown.complete' }, 'Graceful shutdown complete');
      process.exit(0);
    });

    // Force shutdown after 30s
    setTimeout(() => {
      logger.error({ action: 'shutdown.forced' }, 'Forced shutdown after timeout');
      process.exit(1);
    }, 30_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch(err => {
  logger.fatal({ err, action: 'startup.fatal' }, 'Failed to start application');
  process.exit(1);
});

export { app }; // exported for tests
