export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '3000', 10),

  redis: {
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  },

  log: {
    level: process.env.LOG_LEVEL ?? 'info',
  },

  cache: {
    ttl: {
      products: parseInt(process.env.CACHE_TTL_PRODUCTS ?? '900', 10),
      prices: parseInt(process.env.CACHE_TTL_PRICES ?? '300', 10),
      availability: parseInt(process.env.CACHE_TTL_AVAILABILITY ?? '30', 10),
    },
  },

  erp: {
    apiUrl: process.env.ERP_API_URL ?? 'http://localhost:4000',
    timeoutMs: parseInt(process.env.ERP_TIMEOUT_MS ?? '5000', 10),
  },

  checkout: {
    queueConcurrency: parseInt(process.env.CHECKOUT_QUEUE_CONCURRENCY ?? '5', 10),
    maxRetries: parseInt(process.env.CHECKOUT_MAX_RETRIES ?? '5', 10),
    retryDelayMs: parseInt(process.env.CHECKOUT_RETRY_DELAY_MS ?? '1000', 10),
  },
} as const;
