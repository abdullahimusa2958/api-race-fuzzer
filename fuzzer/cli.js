import { parseArgs } from 'node:util';
import { purchase } from '../api/purchase.js';
import { transfer } from '../api/transfer.js';
import { explain, fuzz } from './fuzz.js';
import { withApi } from './harness.js';

const { values } = parseArgs({
  options: {
    target: { type: 'string', default: 'purchase' },
    strategy: { type: 'string', default: 'no-transaction' },
    runs: { type: 'string', default: '100' },
    repeats: { type: 'string', default: '5' },
    seed: { type: 'string' },
  },
});

const strategies = { purchase, transfer }[values.target];
if (!strategies || !Object.hasOwn(strategies, values.strategy)) {
  console.error(`Use --target purchase --strategy ${Object.keys(purchase).join(' | ')}`);
  console.error(`or  --target transfer --strategy ${Object.keys(transfer).join(' | ')}`);
  process.exit(2);
}

const result = await withApi((api) => fuzz({
  ...api,
  target: values.target,
  strategy: values.strategy,
  runs: Number(values.runs),
  repeats: Number(values.repeats),
  seed: values.seed === undefined ? undefined : Number(values.seed),
}));

console.log(`${result.requests} requests, ${result.scenarios} scenarios, seed ${result.seed}`);
console.log(result.raceFound ? `RACE FOUND (after ${result.shrinks} shrinks)` : 'No race found');
if (result.raceFound) console.log(explain(result));
process.exitCode = result.raceFound ? 1 : 0;
