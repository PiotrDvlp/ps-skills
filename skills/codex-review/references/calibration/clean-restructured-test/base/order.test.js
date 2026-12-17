import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOrder } from './order.js';

test('summarizes an order below the free shipping threshold', () => {
  const lines = [{ price: 10, qty: 2 }, { price: 5, qty: 1 }];
  assert.deepEqual(summarizeOrder(lines, 50), { subtotal: 25, itemCount: 3, shipping: 5, total: 30 });
});

test('ships free from the threshold', () => {
  assert.equal(summarizeOrder([{ price: 25, qty: 2 }], 50).shipping, 0);
});
