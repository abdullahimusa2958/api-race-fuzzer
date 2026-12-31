// Fuzzes every strategy of both endpoints and prints one table.
import { purchase } from '../api/purchase.js';
import { transfer } from '../api/transfer.js';
import { explain, fuzz } from './fuzz.js';
import { withApi } from './harness.js';

const results = await withApi(async (api) => {
  const all = [];
  for (const [target, strategies] of Object.entries({ purchase, transfer })) {
    for (const strategy of Object.keys(strategies)) {
      const started = performance.now();
      const result = await fuzz({ ...api, target, strategy });
      all.push({ ...result, seconds: ((performance.now() - started) / 1000).toFixed(1) });
    }
  }
  return all;
});

for (const result of results.filter((r) => r.raceFound)) {
  console.log(`\n${result.target} / ${result.strategy}: smallest failing example`);
  console.log(explain(result));
}
console.log();
console.table(results.map(({ target, strategy, raceFound, scenarios, requests, seconds }) => ({
  endpoint: target, strategy, result: raceFound ? 'RACE FOUND' : 'no race found', scenarios, requests, seconds,
})));
