// Pure logic: no database needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findValidOrder } from '../fuzzer/linearizable.js';
import { targets } from '../fuzzer/targets.js';

const { model } = targets.purchase;
const buy = (quantity) => ({ quantity });

test('two buyers of the last item: one wins, one loses is fine', () => {
  const order = findValidOrder(model, { stock: 1, sold: 0 }, [buy(1), buy(1)], [false, true], { stock: 0, sold: 1 });
  assert.deepEqual(order, [1, 0]);
});

test('two buyers of the last item: both winning is impossible', () => {
  assert.equal(findValidOrder(model, { stock: 1, sold: 0 }, [buy(1), buy(1)], [true, true], { stock: 0, sold: 2 }), null);
});

test('a lost update is caught even though stock never goes negative', () => {
  // 10 in stock, two sales of 1, but stock says 9.
  assert.equal(findValidOrder(model, { stock: 10, sold: 0 }, [buy(1), buy(1)], [true, true], { stock: 9, sold: 2 }), null);
});

test('a wrong refusal is caught even though the totals add up', () => {
  // 5 in stock, yet a purchase of 1 was refused while only 1 was sold.
  assert.equal(findValidOrder(model, { stock: 5, sold: 0 }, [buy(1), buy(1)], [true, false], { stock: 4, sold: 1 }), null);
});
