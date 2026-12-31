// Needs MySQL running.
import test from 'node:test';
import assert from 'node:assert/strict';
import { purchase } from '../api/purchase.js';
import { transfer } from '../api/transfer.js';
import { fuzz } from '../fuzzer/fuzz.js';
import { withApi } from '../fuzzer/harness.js';

const BUGGY = new Set(['no-transaction', 'read-committed', 'repeatable-read']);

test('every strategy behaves as documented', async (t) => {
  await withApi(async (api) => {
    for (const [target, strategies] of Object.entries({ purchase, transfer })) {
      for (const strategy of Object.keys(strategies)) {
        const expected = BUGGY.has(strategy);
        await t.test(`${target}/${strategy}: ${expected ? 'race is found' : 'no race'}`, async () => {
          const result = await fuzz({ ...api, target, strategy, runs: expected ? 100 : 25 });
          assert.equal(result.raceFound, expected, JSON.stringify(result.evidence));
        });
      }
    }
  });
});

test('the API rejects bad input and unknown strategies', async () => {
  await withApi(async ({ baseUrl }) => {
    const post = (path, body) => fetch(baseUrl + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await post('/row-lock/purchase', { productId: 1, quantity: -1 })).status, 400);
    assert.equal((await post('/row-lock/transfer', { from: 1, to: 2, amount: 1.5 })).status, 400);
    assert.equal((await post('/constructor/purchase', { productId: 1, quantity: 1 })).status, 404);
  });
});
