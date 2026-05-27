import Redis from 'ioredis';
import { config } from '../config';
import { logger } from '../logger';

// ─── Cache client (used by productCache) ─────────────────────────────────────
// maxRetriesPerRequest: 3 → falha rápido em operações de cache (não bloqueia)

let cacheClient: Redis | null = null;

export function getRedisClient(): Redis {
  if (!cacheClient) {
    cacheClient = new Redis(config.redis.url, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: true,
    });

    cacheClient.on('connect', () => logger.info({ action: 'redis.cache.connect' }, 'Redis (cache) connected'));
    cacheClient.on('error', (err) => logger.error({ action: 'redis.cache.error', err }, 'Redis (cache) error'));
    cacheClient.on('reconnecting', () => logger.warn({ action: 'redis.cache.reconnecting' }, 'Redis (cache) reconnecting'));
  }
  return cacheClient;
}

// ─── BullMQ client (used by Queue and Worker) ────────────────────────────────
// maxRetriesPerRequest: null → obrigatório pelo BullMQ (conexão persistente)

let bullClient: Redis | null = null;

export function getBullMQRedisClient(): Redis {
  if (!bullClient) {
    bullClient = new Redis(config.redis.url, {
      maxRetriesPerRequest: null,   // BullMQ exige null
      enableReadyCheck: false,      // BullMQ gerencia reconexão internamente
      lazyConnect: true,
    });

    bullClient.on('connect', () => logger.info({ action: 'redis.bullmq.connect' }, 'Redis (BullMQ) connected'));
    bullClient.on('error', (err) => logger.error({ action: 'redis.bullmq.error', err }, 'Redis (BullMQ) error'));
    bullClient.on('reconnecting', () => logger.warn({ action: 'redis.bullmq.reconnecting' }, 'Redis (BullMQ) reconnecting'));
  }
  return bullClient;
}

export async function closeRedisClient(): Promise<void> {
  if (cacheClient) {
    await cacheClient.quit();
    cacheClient = null;
  }
  if (bullClient) {
    await bullClient.quit();
    bullClient = null;
  }
}
