/**
 * Product cache — implements Cache-Aside pattern with:
 *   - L1: in-process Map (TTL 30s, no cross-instance sharing)
 *   - L2: Redis (configurable TTL per data type)
 *   - Fallback: returns stale data when Redis is unavailable
 *   - Stampede prevention: single-flight via a pending promise map
 *
 * In production, L1 would use a proper TTL map (lru-cache or node-cache).
 * Simplified here for clarity.
 */

import { getRedisClient } from './redis';
import { logger } from '../logger';
import { config } from '../config';
import { productRepository } from '../db/inMemory';
import type { Product } from '../db/inMemory';
import {
  cacheHitsTotal,
  cacheMissesTotal,
  cacheLatencyMs,
  erpCallsTotal,
  erpLatencyMs,
} from '../metrics';

// ─── L1 — in-process cache ────────────────────────────────────────────────────

interface L1Entry<T> {
  value: T;
  expiresAt: number;
}

const l1Store = new Map<string, L1Entry<unknown>>();
const L1_TTL_MS = 30_000; // 30 seconds

function l1Get<T>(key: string): T | null {
  const entry = l1Store.get(key) as L1Entry<T> | undefined;
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    l1Store.delete(key);
    return null;
  }
  return entry.value;
}

function l1Set<T>(key: string, value: T): void {
  l1Store.set(key, { value, expiresAt: Date.now() + L1_TTL_MS });
}

// ─── Stampede prevention ──────────────────────────────────────────────────────

// Keeps track of in-flight cache-refresh promises so concurrent misses
// result in only ONE ERP call. All waiters get the same promise.
const inflight = new Map<string, Promise<Product[]>>();

// ─── Stale-while-revalidate buffer ────────────────────────────────────────────

let staleProducts: Product[] | null = null;

// ─── ERP simulation ───────────────────────────────────────────────────────────

async function fetchFromErp(): Promise<Product[]> {
  const start = Date.now();
  const span = { name: 'erp.api.getProducts' };

  // Simulate ERP latency (50-300ms) with occasional failures
  const delay = 50 + Math.random() * 250;
  await new Promise(resolve => setTimeout(resolve, delay));

  // Simulate 5% ERP failure rate
  if (Math.random() < 0.05) {
    erpCallsTotal.inc({ operation: 'getProducts', status: 'error' });
    erpLatencyMs.observe({ operation: 'getProducts' }, Date.now() - start);
    throw new Error('ERP API timeout');
  }

  erpCallsTotal.inc({ operation: 'getProducts', status: 'success' });
  erpLatencyMs.observe({ operation: 'getProducts' }, Date.now() - start);

  // Return in-memory products as if they came from ERP
  return productRepository.findAll();
}

// ─── Public API ───────────────────────────────────────────────────────────────

const REDIS_PRODUCTS_KEY = 'products:catalog:v1';

export interface CachedProductsResult {
  products: Product[];
  cacheHit: boolean;
  cacheLevel: 'l1' | 'l2' | 'miss' | 'stale';
}

export async function getCachedProducts(): Promise<CachedProductsResult> {
  const redis = getRedisClient();

  // ── L1 check ──────────────────────────────────────────────────────────────
  const l1Start = Date.now();
  const l1Result = l1Get<Product[]>(REDIS_PRODUCTS_KEY);
  cacheLatencyMs.observe({ level: 'l1', operation: 'get' }, Date.now() - l1Start);

  if (l1Result) {
    cacheHitsTotal.inc({ level: 'l1', key_type: 'products' });
    return { products: l1Result, cacheHit: true, cacheLevel: 'l1' };
  }
  cacheMissesTotal.inc({ level: 'l1', key_type: 'products' });

  // ── L2 check (Redis) ───────────────────────────────────────────────────────
  try {
    const l2Start = Date.now();
    const cached = await redis.get(REDIS_PRODUCTS_KEY);
    cacheLatencyMs.observe({ level: 'l2', operation: 'get' }, Date.now() - l2Start);

    if (cached) {
      cacheHitsTotal.inc({ level: 'l2', key_type: 'products' });
      const products = JSON.parse(cached) as Product[];
      l1Set(REDIS_PRODUCTS_KEY, products); // populate L1
      return { products, cacheHit: true, cacheLevel: 'l2' };
    }
    cacheMissesTotal.inc({ level: 'l2', key_type: 'products' });
  } catch (err) {
    logger.warn({ action: 'cache.l2.error', err }, 'Redis unavailable, falling through to ERP');
  }

  // ── Stampede prevention ────────────────────────────────────────────────────
  // If there's already an in-flight ERP request for this key, wait for it
  if (inflight.has(REDIS_PRODUCTS_KEY)) {
    logger.debug({ action: 'cache.stampede.wait' }, 'Waiting for in-flight ERP request');
    const products = await inflight.get(REDIS_PRODUCTS_KEY)!;
    return { products, cacheHit: false, cacheLevel: 'miss' };
  }

  // ── ERP fetch ─────────────────────────────────────────────────────────────
  const fetchPromise = fetchFromErp()
    .then(async products => {
      staleProducts = products; // update stale buffer
      l1Set(REDIS_PRODUCTS_KEY, products);

      try {
        const l2SetStart = Date.now();
        await redis.setex(REDIS_PRODUCTS_KEY, config.cache.ttl.products, JSON.stringify(products));
        cacheLatencyMs.observe({ level: 'l2', operation: 'set' }, Date.now() - l2SetStart);
      } catch (err) {
        logger.warn({ action: 'cache.l2.set.error', err }, 'Failed to populate Redis cache');
      }

      return products;
    })
    .finally(() => {
      inflight.delete(REDIS_PRODUCTS_KEY);
    });

  inflight.set(REDIS_PRODUCTS_KEY, fetchPromise);

  try {
    const products = await fetchPromise;
    return { products, cacheHit: false, cacheLevel: 'miss' };
  } catch (err) {
    // ── Fallback: serve stale data ──────────────────────────────────────────
    if (staleProducts) {
      logger.warn({ action: 'cache.fallback.stale' }, 'ERP unavailable — serving stale data');
      return { products: staleProducts, cacheHit: false, cacheLevel: 'stale' };
    }
    throw err;
  }
}

export function invalidateProductsCache(): void {
  l1Store.delete(REDIS_PRODUCTS_KEY);
  const redis = getRedisClient();
  redis.del(REDIS_PRODUCTS_KEY).catch(err =>
    logger.warn({ action: 'cache.invalidate.error', err }, 'Failed to invalidate Redis cache')
  );
  logger.info({ action: 'cache.invalidate', key: REDIS_PRODUCTS_KEY }, 'Cache invalidated');
}

// Exported for testing
export const __testHelpers = {
  clearL1(): void {
    l1Store.clear();
  },
};
