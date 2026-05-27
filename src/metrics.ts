import { Registry, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';

export const registry = new Registry();

// Collect default Node.js metrics (heap, GC, event loop lag, etc.)
collectDefaultMetrics({ register: registry, prefix: 'casecellshop_' });

// ─── HTTP ────────────────────────────────────────────────────────────────────

export const httpRequestsTotal = new Counter({
  name: 'casecellshop_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [registry],
});

export const httpRequestDurationMs = new Histogram({
  name: 'casecellshop_http_request_duration_ms',
  help: 'HTTP request duration in milliseconds',
  labelNames: ['method', 'route'] as const,
  buckets: [10, 50, 100, 200, 300, 500, 1000, 3000, 10000],
  registers: [registry],
});

// ─── Cache ───────────────────────────────────────────────────────────────────

export const cacheHitsTotal = new Counter({
  name: 'casecellshop_cache_hits_total',
  help: 'Cache hits by level and key type',
  labelNames: ['level', 'key_type'] as const,
  registers: [registry],
});

export const cacheMissesTotal = new Counter({
  name: 'casecellshop_cache_misses_total',
  help: 'Cache misses by level and key type',
  labelNames: ['level', 'key_type'] as const,
  registers: [registry],
});

export const cacheLatencyMs = new Histogram({
  name: 'casecellshop_cache_lookup_duration_ms',
  help: 'Cache lookup latency in milliseconds',
  labelNames: ['level', 'operation'] as const,
  buckets: [0.5, 1, 2, 5, 10, 25, 50],
  registers: [registry],
});

// ─── ERP ─────────────────────────────────────────────────────────────────────

export const erpCallsTotal = new Counter({
  name: 'casecellshop_erp_calls_total',
  help: 'Total calls to ERP API',
  labelNames: ['operation', 'status'] as const,
  registers: [registry],
});

export const erpLatencyMs = new Histogram({
  name: 'casecellshop_erp_api_latency_ms',
  help: 'ERP API call latency in milliseconds',
  labelNames: ['operation'] as const,
  buckets: [50, 100, 300, 500, 1000, 2000, 5000, 10000],
  registers: [registry],
});

// ─── Checkout ────────────────────────────────────────────────────────────────

export const checkoutCreatedTotal = new Counter({
  name: 'casecellshop_checkout_created_total',
  help: 'Total checkout orders created',
  registers: [registry],
});

export const checkoutCompletedTotal = new Counter({
  name: 'casecellshop_checkout_completed_total',
  help: 'Total checkout orders confirmed by ERP',
  registers: [registry],
});

export const checkoutFailedTotal = new Counter({
  name: 'casecellshop_checkout_failed_total',
  help: 'Total checkout failures by reason',
  labelNames: ['reason'] as const,
  registers: [registry],
});

export const stockOversellPreventedTotal = new Counter({
  name: 'casecellshop_stock_oversell_prevented_total',
  help: 'Total times overselling was prevented',
  labelNames: ['product_id'] as const,
  registers: [registry],
});

// ─── Queue ───────────────────────────────────────────────────────────────────

export const queueDepth = new Gauge({
  name: 'casecellshop_queue_depth',
  help: 'Current queue depth (waiting jobs)',
  registers: [registry],
});

export const queueDlqDepth = new Gauge({
  name: 'casecellshop_queue_dlq_depth',
  help: 'Current DLQ depth (failed jobs)',
  registers: [registry],
});

export const queueProcessingDurationMs = new Histogram({
  name: 'casecellshop_queue_processing_duration_ms',
  help: 'Queue message processing duration in milliseconds',
  labelNames: ['status'] as const,
  buckets: [100, 500, 1000, 2000, 5000, 10000, 30000],
  registers: [registry],
});

export const queueMessagesPublishedTotal = new Counter({
  name: 'casecellshop_queue_messages_published_total',
  help: 'Total messages published to checkout queue',
  registers: [registry],
});

export const queueDlqMessagesTotal = new Counter({
  name: 'casecellshop_queue_dlq_messages_total',
  help: 'Total messages moved to DLQ',
  labelNames: ['reason'] as const,
  registers: [registry],
});
