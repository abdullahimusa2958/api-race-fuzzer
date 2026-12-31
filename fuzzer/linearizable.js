// The heart of the project: was what the API did POSSIBLE at all?
//
// All requests of a batch are in flight together, so they may take effect in
// any order. The result is correct if at least ONE order, run one request at a
// time against a simple model, gives every response we saw AND the final
// database state we saw. If no order does, the requests interfered.
//
//   model.apply(state, op) -> { state, ok }   the rules, with no concurrency
//   model.key(state)       -> string          equal strings mean equal states
//
// Returns the order (a list of op indexes) or null if there is none.
export function findValidOrder(model, initial, ops, responses, final) {
  const finalKey = model.key(final);
  const deadEnds = new Set();
  const order = [];

  function search(state, doneMask) {
    if (order.length === ops.length) return model.key(state) === finalKey;
    const here = `${doneMask}|${model.key(state)}`;
    if (deadEnds.has(here)) return false;
    for (let i = 0; i < ops.length; i++) {
      if (doneMask & (1 << i)) continue;
      const next = model.apply(state, ops[i]);
      if (next.ok !== responses[i]) continue;
      order.push(i);
      if (search(next.state, doneMask | (1 << i))) return true;
      order.pop();
    }
    deadEnds.add(here);
    return false;
  }

  return search(initial, 0) ? order : null;
}
