import * as fc from 'fast-check';
import { findValidOrder } from './linearizable.js';
import { targets } from './targets.js';

// Sends every operation at the same time and collects the answers.
async function sendTogether(baseUrl, strategy, targetName, ops) {
  const { body } = targets[targetName];
  return Promise.all(ops.map(async (op) => {
    const res = await fetch(`${baseUrl}/${strategy}/${targetName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body(op)),
    });
    await res.text();
    if (res.status !== 201 && res.status !== 409) throw new Error(`unexpected HTTP ${res.status}`);
    return res.status === 201;
  }));
}

// fast-check 5 only offers assert(), which throws a text message on failure.
// We want the details as data, so a small plugin hands them over and
// noDefaultPlugins switches the built-in "throw a message" reporter off.
async function check(property, params) {
  let details;
  const collect = () => ({
    onAllRunsComplete(runDetails) {
      details = runDetails;
    },
  });
  await fc.assert(property, { ...params, noDefaultPlugins: true, plugins: [collect] });
  return details;
}

// Fuzzes one endpoint.
//   runs     how many random scenarios to try
//   repeats  how often to replay each scenario. A race depends on timing, so one
//            clean pass proves little. This also keeps shrinking honest.
export async function fuzz({ baseUrl, db, target: targetName, strategy, runs = 100, repeats = 5, seed }) {
  const target = targets[targetName];
  let requests = 0;
  let evidence = null;
  let crash = null;

  const property = fc.asyncProperty(target.scenario, async ({ initial, ops }) => {
    for (let i = 0; i < repeats; i++) {
      await target.reset(db, initial);
      let responses;
      try {
        responses = await sendTogether(baseUrl, strategy, targetName, ops);
      } catch (err) {
        crash = err;
        throw err;
      }
      requests += ops.length;
      const final = await target.read(db);
      if (!findValidOrder(target.model, initial, ops, responses, final)) {
        // fast-check keeps shrinking after this, so the last evidence we
        // store belongs to the smallest failing scenario.
        evidence = { initial, ops, responses, final };
        return false;
      }
    }
    return true;
  });

  const result = await check(property, { numRuns: runs, seed });
  // A crash (server down, HTTP 500) is not a race. Report it as what it is.
  if (crash) throw crash;
  return {
    target: targetName,
    strategy,
    raceFound: result.failed,
    scenarios: result.numRuns,
    shrinks: result.numShrinks,
    requests,
    seed: result.seed,
    evidence,
  };
}

export function explain({ target: targetName, evidence }) {
  if (!evidence) return 'no race found';
  const { describe } = targets[targetName];
  const { initial, ops, responses, final } = evidence;
  return [
    `  start:   ${JSON.stringify(initial)}`,
    ...ops.map((op, i) => `  request: ${describe(op)} -> ${responses[i] ? '201 accepted' : '409 refused'}`),
    `  end:     ${JSON.stringify(final)}`,
    '  No one-at-a-time order of these requests can give this result.',
  ].join('\n');
}
