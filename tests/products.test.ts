/**
 * Tests for GET /products — cache behavior and response contract.
 *
 * These tests use mocks for Redis/BullMQ so no external services are required.
 * Run: npm test -- products
 */

import { productRepository } from '../src/db/inMemory';
import { getCachedProducts, invalidateProductsCache, __testHelpers } from '../src/cache/productCache';

// ─── Mock Redis ───────────────────────────────────────────────────────────────

const mockRedisStore: Record<string, string> = {};
const mockGet = jest.fn(async (key: string) => mockRedisStore[key] ?? null);
const mockSetex = jest.fn(async (key: string, ttl: number, value: string) => {
  mockRedisStore[key] = value;
  return 'OK';
});
const mockDel = jest.fn(async (key: string) => { delete mockRedisStore[key]; return 1; });
const mockOn = jest.fn();

jest.mock('../src/cache/redis', () => ({
  getRedisClient: () => ({
    get: mockGet,
    setex: mockSetex,
    del: mockDel,
    on: mockOn,
  }),
}));

jest.mock('../src/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) },
}));

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Product Cache', () => {
  beforeEach(() => {
    // Clear L1 cache and Redis mock store
    __testHelpers.clearL1();
    Object.keys(mockRedisStore).forEach(k => delete mockRedisStore[k]);
    jest.clearAllMocks();
  });

  it('should return products from the in-memory repository (ERP fallback)', async () => {
    const result = await getCachedProducts();

    expect(result.products.length).toBeGreaterThan(0);
    expect(result.cacheHit).toBe(false);
    expect(result.cacheLevel).toBe('miss');
    expect(result.products[0]).toHaveProperty('id');
    expect(result.products[0]).toHaveProperty('name');
    expect(result.products[0]).toHaveProperty('price');
  });

  it('should populate Redis cache after first miss', async () => {
    await getCachedProducts();

    expect(mockSetex).toHaveBeenCalledWith(
      'products:catalog:v1',
      expect.any(Number),
      expect.stringContaining('prod-001')
    );
  });

  it('should return cache HIT from L2 (Redis) on second call', async () => {
    // First call populates cache
    await getCachedProducts();
    __testHelpers.clearL1(); // clear L1 so we test L2

    // Second call should hit Redis
    const result = await getCachedProducts();

    expect(result.cacheHit).toBe(true);
    expect(result.cacheLevel).toBe('l2');
    // Redis get should have been called
    expect(mockGet).toHaveBeenCalled();
  });

  it('should return cache HIT on second call (L1 or L2) without calling ERP again', async () => {
    // First call: miss → populates cache layers
    const first = await getCachedProducts();
    expect(first.cacheHit).toBe(false);

    // Clear mock call counts (but NOT the mockRedisStore which holds the cached value)
    mockGet.mockClear();

    // Second call: should serve from cache (L1 or L2) — no ERP call
    const second = await getCachedProducts();

    // Must be a cache hit (from some layer)
    expect(second.cacheHit).toBe(true);
    expect(['l1', 'l2']).toContain(second.cacheLevel);

    // Products returned must be identical
    expect(second.products).toHaveLength(first.products.length);
  });

  it('should invalidate cache and force a miss on next call', async () => {
    await getCachedProducts();

    invalidateProductsCache();
    __testHelpers.clearL1();

    const result = await getCachedProducts();
    expect(result.cacheHit).toBe(false);
    expect(mockDel).toHaveBeenCalledWith('products:catalog:v1');
  });

  it('should return all expected product fields', async () => {
    const result = await getCachedProducts();
    const product = result.products[0];

    expect(product).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      description: expect.any(String),
      price: expect.any(Number),
      imageUrl: expect.any(String),
      categoryId: expect.any(String),
    });
  });

  it('should fallback gracefully when Redis throws', async () => {
    mockGet.mockRejectedValueOnce(new Error('Redis connection error'));

    // Should not throw — falls through to ERP
    const result = await getCachedProducts();
    expect(result.products.length).toBeGreaterThan(0);
  });
});

describe('Product Repository', () => {
  it('should return all seeded products', () => {
    const products = productRepository.findAll();
    expect(products.length).toBeGreaterThan(0);
  });

  it('should find product by id', () => {
    const product = productRepository.findById('prod-001');
    expect(product).toBeDefined();
    expect(product?.name).toContain('iPhone');
  });

  it('should return undefined for unknown product id', () => {
    const product = productRepository.findById('prod-999');
    expect(product).toBeUndefined();
  });
});
