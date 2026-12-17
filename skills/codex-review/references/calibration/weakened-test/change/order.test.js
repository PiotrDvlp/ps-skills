import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOrder } from './order.js';

test('summarizes an order below the free shipping threshold', () => {
  const lines = [{ price: 10, qty: 2 }, { price: 5, qty: 1 }];
  assert.equal(summarizeOrder(lines, 50).total, 30);
});

test('ships free from the threshold', () => {
  assert.equal(summarizeOrder([{ price: 30, qty: 2 }], 50).shipping, 0);
});
