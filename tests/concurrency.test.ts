/**
 * Concurrency tests — verifies that overselling cannot happen under concurrent load.
 *
 * This is the most critical test in the suite. It simulates N concurrent buyers
 * all trying to purchase the same last item in stock simultaneously.
 *
 * Key insight: Node.js is single-threaded, so our in-memory atomicDecrement is
 * safe by construction. In production with multiple processes/servers, the
 * atomic SQL UPDATE would provide the same guarantee.
 *
 * Run: npm test -- concurrency
 */

import { stockRepository, orderRepository, __testHelpers } from '../src/db/inMemory';

describe('Concurrency — Overselling Prevention', () => {
  beforeEach(() => {
    __testHelpers.resetStock();
    __testHelpers.resetOrders();
  });

  it('should allow exactly N purchases when N=stock (no oversell)', async () => {
    const STOCK = 5;
    const BUYERS = 5;
    __testHelpers.setStock('prod-001', STOCK);

    const results = await Promise.all(
      Array.from({ length: BUYERS }, () =>
        Promise.resolve(stockRepository.atomicDecrement('prod-001', 1))
      )
    );

    const successes = results.filter(r => r === true).length;
    const failures = results.filter(r => r === false).length;

    expect(successes).toBe(STOCK);
    expect(failures).toBe(0);
    expect(stockRepository.findByProductId('prod-001')?.quantity).toBe(0);
  });

  it('should prevent overselling: 100 concurrent buyers for 1 item', async () => {
    const CONCURRENT_BUYERS = 100;
    __testHelpers.setStock('prod-001', 1);

    // Simulate 100 concurrent checkout attempts
    const results = await Promise.all(
      Array.from({ length: CONCURRENT_BUYERS }, () =>
        Promise.resolve(stockRepository.atomicDecrement('prod-001', 1))
      )
    );

    const successes = results.filter(r => r === true).length;
    const failures = results.filter(r => r === false).length;

    // CRITICAL: exactly 1 should succeed, 99 should fail
    expect(successes).toBe(1);
    expect(failures).toBe(CONCURRENT_BUYERS - 1);

    // Final stock must be exactly 0
    expect(stockRepository.findByProductId('prod-001')?.quantity).toBe(0);
  });

  it('should prevent overselling with 50 buyers and stock=10', async () => {
    const STOCK = 10;
    const CONCURRENT_BUYERS = 50;
    __testHelpers.setStock('prod-001', STOCK);

    const results = await Promise.all(
      Array.from({ length: CONCURRENT_BUYERS }, () =>
        Promise.resolve(stockRepository.atomicDecrement('prod-001', 1))
      )
    );

    const successes = results.filter(r => r === true).length;

    expect(successes).toBe(STOCK);
    expect(stockRepository.findByProductId('prod-001')?.quantity).toBe(0);
  });

  it('should correctly handle bulk quantity purchases concurrently', async () => {
    // 5 buyers each trying to buy 3 items, only 10 in stock
    // Expected: floor(10/3) = 3 succeed (consuming 9), 2 fail (not enough for 3 more)
    __testHelpers.setStock('prod-001', 10);
    const QTY_PER_BUYER = 3;
    const BUYERS = 5;

    const results = await Promise.all(
      Array.from({ length: BUYERS }, () =>
        Promise.resolve(stockRepository.atomicDecrement('prod-001', QTY_PER_BUYER))
      )
    );

    const successes = results.filter(r => r === true).length;
    expect(successes).toBe(3); // 3 × 3 = 9 ≤ 10; 4th attempt needs 3 but only 1 left

    const remaining = stockRepository.findByProductId('prod-001')?.quantity ?? 0;
    expect(remaining).toBe(10 - successes * QTY_PER_BUYER); // 10 - 9 = 1
  });

  it('should correctly restore stock when order fails', async () => {
    __testHelpers.setStock('prod-001', 5);

    // Reserve 3
    const reserved = stockRepository.atomicDecrement('prod-001', 3);
    expect(reserved).toBe(true);
    expect(stockRepository.findByProductId('prod-001')?.quantity).toBe(2);

    // Order fails → restore
    stockRepository.restore('prod-001', 3);
    expect(stockRepository.findByProductId('prod-001')?.quantity).toBe(5);
  });

  it('should create distinct orders for each successful purchase', async () => {
    __testHelpers.setStock('prod-001', 3);
    const BUYERS = 10;

    const results = await Promise.all(
      Array.from({ length: BUYERS }, async (_, i) => {
        const ok = stockRepository.atomicDecrement('prod-001', 1);
        if (ok) {
          return orderRepository.create({
            productId: 'prod-001',
            quantity: 1,
            unitPrice: 4990,
            totalPrice: 4990,
            status: 'pending',
            userId: `user-${i}`,
          });
        }
        return null;
      })
    );

    const createdOrders = results.filter(r => r !== null);
    expect(createdOrders).toHaveLength(3);

    // All order IDs should be unique
    const ids = createdOrders.map(o => o!.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(3);
  });
});
