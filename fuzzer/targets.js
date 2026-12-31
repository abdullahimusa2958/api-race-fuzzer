import * as fc from 'fast-check';

// Everything the fuzzer must know about an endpoint:
//   scenario  how to invent a random starting state and random requests
//   reset     put the starting state into MySQL
//   read      read the final state straight from MySQL (never through the API)
//   body      turn an operation into an HTTP request body
//   model     the correct behaviour with one request at a time

const small = (min, max) => fc.integer({ min, max });

const purchase = {
  scenario: fc.record({
    initial: fc.record({ stock: small(0, 8) }).map(({ stock }) => ({ stock, sold: 0 })),
    ops: fc.array(fc.record({ quantity: small(1, 4) }), { minLength: 1, maxLength: 8 }),
  }),

  async reset(db, { stock }) {
    await db.query('DELETE FROM orders');
    await db.query('REPLACE INTO products (id, stock) VALUES (1, ?)', [stock]);
  },

  async read(db) {
    const [[{ stock }]] = await db.query('SELECT stock FROM products WHERE id = 1');
    const [[{ sold }]] = await db.query('SELECT COALESCE(SUM(quantity), 0) AS sold FROM orders');
    return { stock, sold: Number(sold) };
  },

  body: ({ quantity }) => ({ productId: 1, quantity }),
  describe: ({ quantity }) => `buy ${quantity}`,

  model: {
    apply({ stock, sold }, { quantity }) {
      if (stock < quantity) return { state: { stock, sold }, ok: false };
      return { state: { stock: stock - quantity, sold: sold + quantity }, ok: true };
    },
    key: ({ stock, sold }) => `${stock},${sold}`,
  },
};

const ACCOUNTS = 3;

const transfer = {
  scenario: fc.record({
    initial: fc.array(small(0, 20), { minLength: ACCOUNTS, maxLength: ACCOUNTS }),
    ops: fc.array(
      fc.record({ from: small(1, ACCOUNTS), to: small(1, ACCOUNTS), amount: small(1, 10) }),
      { minLength: 1, maxLength: 8 },
    ),
  }),

  async reset(db, balances) {
    const rows = balances.map((balance, i) => [i + 1, balance]);
    await db.query('REPLACE INTO accounts (id, balance) VALUES ?', [rows]);
  },

  async read(db) {
    const [rows] = await db.query('SELECT balance FROM accounts WHERE id <= ? ORDER BY id', [ACCOUNTS]);
    return rows.map((row) => row.balance);
  },

  body: (op) => op,
  describe: ({ from, to, amount }) => `move ${amount} from #${from} to #${to}`,

  model: {
    apply(balances, { from, to, amount }) {
      if (from === to || balances[from - 1] < amount) return { state: balances, ok: false };
      const state = [...balances];
      state[from - 1] -= amount;
      state[to - 1] += amount;
      return { state, ok: true };
    },
    key: (balances) => balances.join(','),
  },
};

export const targets = { purchase, transfer };
