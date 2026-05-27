/**
 * In-memory data store — simulates the shop's own database.
 *
 * Simplification note: in production this would be PostgreSQL (or MySQL) with
 * proper transactions, indices, and connection pooling.
 * Here we use a Map + Mutex pattern to demonstrate the atomic-update logic
 * without introducing a real DB dependency.
 */

import { v4 as uuidv4 } from 'uuid';

// ─── Domain types ─────────────────────────────────────────────────────────────

export interface Product {
  id: string;
  name: string;
  description: string;
  price: number;          // in cents to avoid float precision issues
  imageUrl: string;
  categoryId: string;
}

export interface StockEntry {
  productId: string;
  quantity: number;       // available stock (not reserved)
  reserved: number;       // sum of active reservations
  updatedAt: Date;
}

export type OrderStatus = 'pending' | 'processing' | 'confirmed' | 'failed';

export interface Order {
  id: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  status: OrderStatus;
  userId?: string;
  erpReference?: string;  // ERP order ID after confirmation
  createdAt: Date;
  updatedAt: Date;
}

export interface IdempotencyRecord {
  key: string;
  orderId: string;
  createdAt: Date;
  expiresAt: Date;
}

// ─── Seed data ────────────────────────────────────────────────────────────────

const SEED_PRODUCTS: Product[] = [
  {
    id: 'prod-001',
    name: 'Capinha iPhone 15 Pro Max — Silicone Preta',
    description: 'Capinha de silicone premium com proteção MagSafe.',
    price: 4990,
    imageUrl: 'https://example.com/products/001.jpg',
    categoryId: 'iphone',
  },
  {
    id: 'prod-002',
    name: 'Capinha Samsung Galaxy S24 Ultra — Transparente',
    description: 'Capinha transparente hard shell anti-amarelamento.',
    price: 3990,
    imageUrl: 'https://example.com/products/002.jpg',
    categoryId: 'samsung',
  },
  {
    id: 'prod-003',
    name: 'Capinha Motorola Edge 40 — Couro Marrom',
    description: 'Capinha carteira em couro vegano com slots para cartão.',
    price: 6990,
    imageUrl: 'https://example.com/products/003.jpg',
    categoryId: 'motorola',
  },
  {
    id: 'prod-004',
    name: 'Capinha Universal 6.7" — Silicone Azul',
    description: 'Compatível com a maioria dos smartphones 6.7".',
    price: 1990,
    imageUrl: 'https://example.com/products/004.jpg',
    categoryId: 'universal',
  },
];

const SEED_STOCK: StockEntry[] = [
  { productId: 'prod-001', quantity: 50, reserved: 0, updatedAt: new Date() },
  { productId: 'prod-002', quantity: 100, reserved: 0, updatedAt: new Date() },
  { productId: 'prod-003', quantity: 25, reserved: 0, updatedAt: new Date() },
  { productId: 'prod-004', quantity: 1, reserved: 0, updatedAt: new Date() }, // intentionally low for tests
];

// ─── Stores ───────────────────────────────────────────────────────────────────

const products = new Map<string, Product>(SEED_PRODUCTS.map(p => [p.id, p]));
const stock = new Map<string, StockEntry>(SEED_STOCK.map(s => [s.productId, s]));
const orders = new Map<string, Order>();
const idempotencyRecords = new Map<string, IdempotencyRecord>();

// ─── Product repository ───────────────────────────────────────────────────────

export const productRepository = {
  findAll(): Product[] {
    return Array.from(products.values());
  },

  findById(id: string): Product | undefined {
    return products.get(id);
  },
};

// ─── Stock repository ─────────────────────────────────────────────────────────

export const stockRepository = {
  findByProductId(productId: string): StockEntry | undefined {
    return stock.get(productId);
  },

  /**
   * Atomic conditional decrement — the core of overselling prevention.
   *
   * Equivalent SQL (production):
   *   UPDATE stock SET quantity = quantity - qty, updated_at = NOW()
   *   WHERE product_id = ? AND quantity >= qty
   *   RETURNING quantity;
   *
   * Returns true if decrement succeeded (stock was sufficient), false otherwise.
   * The in-memory map mutation + synchronous JS event loop gives us the
   * atomicity that a DB transaction would provide in production.
   */
  atomicDecrement(productId: string, qty: number): boolean {
    const entry = stock.get(productId);
    if (!entry || entry.quantity < qty) {
      return false;
    }
    // Single synchronous mutation — safe within Node's single-threaded event loop
    entry.quantity -= qty;
    entry.updatedAt = new Date();
    stock.set(productId, entry);
    return true;
  },

  /**
   * Restore stock (used on checkout failure / DLQ reconciliation).
   */
  restore(productId: string, qty: number): void {
    const entry = stock.get(productId);
    if (entry) {
      entry.quantity += qty;
      entry.updatedAt = new Date();
      stock.set(productId, entry);
    }
  },
};

// ─── Order repository ─────────────────────────────────────────────────────────

export const orderRepository = {
  create(data: Omit<Order, 'id' | 'createdAt' | 'updatedAt'>): Order {
    const order: Order = {
      ...data,
      id: `ord-${uuidv4()}`,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    orders.set(order.id, order);
    return order;
  },

  findById(id: string): Order | undefined {
    return orders.get(id);
  },

  updateStatus(id: string, status: OrderStatus, erpReference?: string): Order | undefined {
    const order = orders.get(id);
    if (!order) return undefined;
    order.status = status;
    order.updatedAt = new Date();
    if (erpReference) order.erpReference = erpReference;
    orders.set(id, order);
    return order;
  },

  findAll(): Order[] {
    return Array.from(orders.values());
  },
};

// ─── Idempotency repository ───────────────────────────────────────────────────

export const idempotencyRepository = {
  find(key: string): IdempotencyRecord | undefined {
    const record = idempotencyRecords.get(key);
    if (record && record.expiresAt < new Date()) {
      idempotencyRecords.delete(key);
      return undefined;
    }
    return record;
  },

  save(key: string, orderId: string, ttlHours = 24): IdempotencyRecord {
    const record: IdempotencyRecord = {
      key,
      orderId,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + ttlHours * 60 * 60 * 1000),
    };
    idempotencyRecords.set(key, record);
    return record;
  },
};

// ─── Test helpers ─────────────────────────────────────────────────────────────

export const __testHelpers = {
  resetStock(): void {
    stock.clear();
    SEED_STOCK.forEach(s => stock.set(s.productId, { ...s, updatedAt: new Date() }));
  },

  resetOrders(): void {
    orders.clear();
    idempotencyRecords.clear();
  },

  setStock(productId: string, quantity: number): void {
    const existing = stock.get(productId);
    if (existing) {
      stock.set(productId, { ...existing, quantity, updatedAt: new Date() });
    } else {
      stock.set(productId, { productId, quantity, reserved: 0, updatedAt: new Date() });
    }
  },

  getOrderCount(): number {
    return orders.size;
  },
};
