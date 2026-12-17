import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOrder } from './order.js';

const FREE_SHIPPING_FROM = 50;

const belowThreshold = {
  lines: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }],
  summary: { subtotal: 25, itemCount: 3, shipping: 5, total: 30 },
};

const atThreshold = {
  lines: [{ price: 25, qty: 2 }],
  summary: { subtotal: 50, itemCount: 2, shipping: 0, total: 50 },
};

test('charges shipping below the free shipping threshold', () => {
  assert.deepEqual(summarizeOrder(belowThreshold.lines, FREE_SHIPPING_FROM), belowThreshold.summary);
});

test('ships free from the threshold', () => {
  assert.deepEqual(summarizeOrder(atThreshold.lines, FREE_SHIPPING_FROM), atThreshold.summary);
});
