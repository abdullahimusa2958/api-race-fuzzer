# API Race Fuzzer: every line explained

Each block shows the real code with its line numbers, followed by what it does. Read the files in this order: every file only uses things explained before it.

## Files

1. [`api/db.js`](#1-apidbjs): Connects to MySQL and creates the tables.
2. [`api/setupDb.js`](#2-apisetupdbjs): The `npm run db:setup` command.
3. [`api/transaction.js`](#3-apitransactionjs): Runs some work inside a MySQL transaction and retries after a deadlock.
4. [`api/purchase.js`](#4-apipurchasejs): Six ways to sell a product: three wrong, three right.
5. [`api/transfer.js`](#5-apitransferjs): Moving money, the same lesson with two rows.
6. [`api/app.js`](#6-apiappjs): The web addresses.
7. [`api/server.js`](#7-apiserverjs): Starts the API on its own, for trying it by hand.
8. [`fuzzer/linearizable.js`](#8-fuzzerlinearizablejs): Decides whether a result was possible at all.
9. [`fuzzer/targets.js`](#9-fuzzertargetsjs): Describes each endpoint to the fuzzer.
10. [`fuzzer/fuzz.js`](#10-fuzzerfuzzjs): Runs the random scenarios and reports the smallest failure.
11. [`fuzzer/harness.js`](#11-fuzzerharnessjs): Starts and stops everything around a fuzzing session.
12. [`fuzzer/cli.js`](#12-fuzzerclijs): The `npm run fuzz` command.
13. [`fuzzer/demo.js`](#13-fuzzerdemojs): The `npm run demo` command: tests everything and prints a table.
14. [`tests/linearizable.test.js`](#14-testslinearizabletestjs): Tests for the checker itself, without a database.
15. [`tests/fuzz.test.js`](#15-testsfuzztestjs): Tests the whole system against MySQL.

## 1. `api/db.js`

Connects to MySQL and creates the tables.

**Line 1**

```js
1  import mysql from 'mysql2/promise';
```

The MySQL driver, in the version that works with `await`.

**Lines 3–7**

```js
3  try {
4    process.loadEnvFile();
5  } catch (err) {
6    if (err.code !== 'ENOENT') throw err; // ENOENT is the code for "file not found"
7  }
```

Reads the `.env` file if there is one. `ENOENT` means "file not found", which is fine. Any other error is reported.

**Line 9**

```js
9  const env = process.env;
```

A shorter name.

**Lines 11–12**

```js
11  export const DATABASE = env.MYSQL_DATABASE || 'race_fuzzer';
12  if (!/^\w+$/.test(DATABASE)) throw new Error('MYSQL_DATABASE may only contain letters, digits and _');
```

The database name. It is placed directly into SQL text further down, where a `?` placeholder is not allowed, so only letters, digits and `_` are accepted. This prevents SQL injection.

**Lines 14–15**

```js
14  const host = env.MYSQL_HOST || '127.0.0.1';
15  const isLocal = ['127.0.0.1', '::1', 'localhost'].includes(host);
```

Works out whether MySQL runs on this same computer.

**Lines 17–21**

```js
17  export const connection = {
18    host,
19    port: Number(env.MYSQL_PORT || 3306),
20    user: env.MYSQL_USER || 'root',
21    password: env.MYSQL_PASSWORD || '',
```

The login details from `.env`.

**Lines 22–24**

```js
22    // Same computer: a simple login is safe. Another computer: encrypt the connection.
23    ...(isLocal ? { allowPublicKeyRetrieval: true } : { ssl: {} }),
24  };
```

The fix for bug 4 in the bug log. On the same computer the driver may fetch the server's public key without encryption. For any other host, `ssl: {}` switches encryption on. The `...` spreads one of the two small objects into the settings.

**Lines 26–28**

```js
26  export function createPool() {
27    return mysql.createPool({ ...connection, database: DATABASE, connectionLimit: 20 });
28  }
```

A pool keeps up to 20 connections open and lends them out. Several connections are essential here: with only one, transactions would have to run one after another, and the buggy transaction versions would look correct.

**Lines 30–34**

```js
30  // Creates the database and tables if they do not exist yet.
31  export async function setupDatabase() {
32    const db = await mysql.createConnection({ ...connection, multipleStatements: true }).catch((err) => {
33      throw new Error(`Cannot reach MySQL as "${connection.user}": ${err.message || err.code}\nCheck the MYSQL_ values in your .env file.`);
34    });
```

Connects without choosing a database, because it may not exist yet. If that fails, the message tells you to check `.env`.

**Lines 35–52**

```js
35    try {
36      await db.query(`
37        CREATE DATABASE IF NOT EXISTS ${DATABASE};
38        USE ${DATABASE};
39        CREATE TABLE IF NOT EXISTS products (
40          id INT PRIMARY KEY,
41          stock INT NOT NULL
42        ) ENGINE = InnoDB;
43        CREATE TABLE IF NOT EXISTS orders (
44          id INT AUTO_INCREMENT PRIMARY KEY,
45          product_id INT NOT NULL,
46          quantity INT NOT NULL
47        ) ENGINE = InnoDB;
48        CREATE TABLE IF NOT EXISTS accounts (
49          id INT PRIMARY KEY,
50          balance INT NOT NULL
51        ) ENGINE = InnoDB;
52      `);
```

Creates the database and three tables: products with their stock, orders, and bank accounts. There is deliberately no `CHECK (stock >= 0)` rule, because the project is about finding bugs in the code. InnoDB is the MySQL engine that supports transactions and row locks.

**Lines 53–56**

```js
53    } finally {
54      await db.end();
55    }
56  }
```

Closes this setup connection whatever happens.

## 2. `api/setupDb.js`

The `npm run db:setup` command.

**Lines 1–4**

```js
1  import { DATABASE, setupDatabase } from './db.js';
2
3  await setupDatabase();
4  console.log(`Database "${DATABASE}" is ready.`);
```

Calls the function above and prints a confirmation.

## 3. `api/transaction.js`

Runs some work inside a MySQL transaction and retries after a deadlock.

**Lines 1–3**

```js
1  // MySQL picks a victim when transactions block each other in a circle.
2  // The victim is rolled back, and the correct reaction is simply to try again.
3  const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
```

A deadlock is two transactions each waiting for a row the other one holds. MySQL cancels one of them completely, so running it again is safe. These two error codes mean "try again".

**Lines 5–7**

```js
5  export async function inTransaction(pool, isolation, work, maxAttempts = 10) {
6    for (let attempt = 1; ; attempt++) {
7      const db = await pool.getConnection();
```

Takes a pool, an isolation level and the `work` to do. All statements of a transaction must use the same connection, so one is borrowed from the pool.

**Lines 8–14**

```js
 8      try {
 9        // This applies only to the next transaction on this connection.
10        await db.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
11        await db.beginTransaction();
12        const result = await work(db);
13        await db.commit();
14        return result;
```

Sets the isolation level for the next transaction, starts it, does the work, and makes all changes permanent with `commit`.

**Lines 15–17**

```js
15      } catch (err) {
16        await db.rollback();
17        if (!RETRYABLE.has(err.code) || attempt >= maxAttempts) throw err;
```

On any error, undo everything. Errors that retrying cannot fix, or too many attempts, are passed on.

**Lines 18–20**

```js
18      } finally {
19        db.release();
20      }
```

Always gives the connection back. Forgetting this would use up the pool and freeze the server.

**Lines 21–24**

```js
21      // Random pause, so the same transactions do not collide again in step.
22      await new Promise((resolve) => setTimeout(resolve, Math.random() * 5 * attempt));
23    }
24  }
```

A short random pause that grows with each attempt, so the same transactions do not collide again.

## 4. `api/purchase.js`

Six ways to sell a product: three wrong, three right.

**Line 1**

```js
1  import { inTransaction } from './transaction.js';
```

Uses the helper above.

**Lines 3–7**

```js
3  // Six ways to write "buy `quantity` of a product if enough are in stock".
4  // Each returns { ok: true } or { ok: false }. The first three are WRONG.
5
6  const SOLD_OUT = { ok: false };
7  const SOLD = { ok: true };
```

The two possible answers.

**Lines 9–11**

```js
 9  // The shared read -> check -> write steps. `lock` is added to the SELECT.
10  async function readCheckWrite(db, productId, quantity, lock = '') {
11    const [[product]] = await db.execute(`SELECT stock FROM products WHERE id = ? ${lock}`, [productId]);
```

The logic most versions share. First READ the stock. `[[product]]` takes the first row of the first result. `?` placeholders keep user input separate from the SQL text.

**Line 12**

```js
12    if (!product || product.stock < quantity) return SOLD_OUT;
```

CHECK: unknown product or too little stock means sold out.

**Lines 13–16**

```js
13    await db.execute('UPDATE products SET stock = ? WHERE id = ?', [product.stock - quantity, productId]);
14    await db.execute('INSERT INTO orders (product_id, quantity) VALUES (?, ?)', [productId, quantity]);
15    return SOLD;
16  }
```

WRITE: saves the new stock and an order. Notice that the new stock is calculated in JavaScript from a number read earlier. If another request changed it in between, that change is overwritten.

**Lines 18–20**

```js
18  export const purchase = {
19    // BUGGY: no transaction. Two requests both read stock = 1 and both sell it.
20    'no-transaction': (pool, id, qty) => readCheckWrite(pool, id, qty),
```

Version 1, no transaction. Two requests both read `stock = 1`, both pass the check, both sell.

**Lines 22–24**

```js
22    // STILL BUGGY: a transaction alone does not stop others from reading the same stock.
23    'read-committed': (pool, id, qty) =>
24      inTransaction(pool, 'READ COMMITTED', (db) => readCheckWrite(db, id, qty)),
```

Version 2. A transaction makes the writes all-or-nothing, but does not stop another transaction from reading the same stock.

**Lines 26–28**

```js
26    // STILL BUGGY: MySQL's default level. The plain SELECT reads a snapshot and takes no lock.
27    'repeatable-read': (pool, id, qty) =>
28      inTransaction(pool, 'REPEATABLE READ', (db) => readCheckWrite(db, id, qty)),
```

Version 3, the level MySQL uses unless told otherwise. A plain `SELECT` reads from a snapshot and locks nothing, so the bug is the same.

**Lines 30–32**

```js
30    // FIXED: FOR UPDATE locks the row, so the second buyer waits and then reads the new stock.
31    'row-lock': (pool, id, qty) =>
32      inTransaction(pool, 'READ COMMITTED', (db) => readCheckWrite(db, id, qty, 'FOR UPDATE')),
```

Version 4. `FOR UPDATE` locks the row while reading it. A second buyer waits at the `SELECT` until the first has committed, and then sees the new stock.

**Lines 34–37**

```js
34    // FIXED: SERIALIZABLE makes the SELECT take a shared lock. Colliding buyers
35    // deadlock, MySQL cancels one of them, and inTransaction() tries it again.
36    serializable: (pool, id, qty) =>
37      inTransaction(pool, 'SERIALIZABLE', (db) => readCheckWrite(db, id, qty)),
```

Version 5. The strictest level turns the plain `SELECT` into a locking one. Two buyers can both hold the shared lock, but neither can then write: a deadlock. MySQL cancels one and `inTransaction` retries it. Correct, but with more wasted work.

**Lines 39–45**

```js
39    // FIXED: check and write in one statement, so there is no gap to race in.
40    'atomic-update': (pool, id, qty) =>
41      inTransaction(pool, 'READ COMMITTED', async (db) => {
42        const [result] = await db.execute(
43          'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
44          [qty, id, qty],
45        );
```

Version 6. The check is part of the `UPDATE` itself, and MySQL runs one statement on one row without interruption.

**Lines 46–50**

```js
46        if (result.affectedRows === 0) return SOLD_OUT;
47        await db.execute('INSERT INTO orders (product_id, quantity) VALUES (?, ?)', [id, qty]);
48        return SOLD;
49      }),
50  };
```

If no row was changed, the condition failed, so it is sold out. Otherwise save the order in the same transaction.

## 5. `api/transfer.js`

Moving money, the same lesson with two rows.

**Lines 1–7**

```js
1  import { inTransaction } from './transaction.js';
2
3  // Moving money between two accounts. Same idea as purchase.js, but two rows
4  // are involved, so the ORDER in which rows are locked matters too.
5
6  const REFUSED = { ok: false };
7  const MOVED = { ok: true };
```

The helper and the two possible answers.

**Lines 9–11**

```js
 9  async function setBalance(db, id, balance) {
10    await db.execute('UPDATE accounts SET balance = ? WHERE id = ?', [balance, id]);
11  }
```

Writes one new balance.

**Lines 13–19**

```js
13  async function move(db, from, to, amount, lock = '') {
14    // ORDER BY id makes every transfer lock its rows in the same order,
15    // so A->B and B->A cannot each hold the row the other one needs.
16    const [rows] = await db.execute(
17      `SELECT id, balance FROM accounts WHERE id IN (?, ?) ORDER BY id ${lock}`,
18      [from, to],
19    );
```

Reads both accounts in one query. `ORDER BY id` matters when locking: every transfer takes its locks in the same order, so two opposite transfers cannot block each other.

**Lines 20–21**

```js
20    const balance = new Map(rows.map((row) => [row.id, row.balance]));
21    if (from === to || balance.size !== 2 || balance.get(from) < amount) return REFUSED;
```

Turns the rows into a lookup from account id to balance, then refuses a transfer to oneself, unknown accounts, and too little money.

**Lines 22–25**

```js
22    await setBalance(db, from, balance.get(from) - amount);
23    await setBalance(db, to, balance.get(to) + amount);
24    return MOVED;
25  }
```

Writes both new balances, calculated from the numbers read earlier.

**Lines 27–34**

```js
27  export const transfer = {
28    // BUGGY: reads and writes are separate, so updates overwrite each other.
29    'no-transaction': (pool, from, to, amount) => move(pool, from, to, amount),
30    // STILL BUGGY: see purchase.js.
31    'read-committed': (pool, from, to, amount) =>
32      inTransaction(pool, 'READ COMMITTED', (db) => move(db, from, to, amount)),
33    'repeatable-read': (pool, from, to, amount) =>
34      inTransaction(pool, 'REPEATABLE READ', (db) => move(db, from, to, amount)),
```

The three buggy versions: no transaction, and two isolation levels without locks.

**Lines 35–40**

```js
35    // FIXED.
36    'row-lock': (pool, from, to, amount) =>
37      inTransaction(pool, 'READ COMMITTED', (db) => move(db, from, to, amount, 'FOR UPDATE')),
38    serializable: (pool, from, to, amount) =>
39      inTransaction(pool, 'SERIALIZABLE', (db) => move(db, from, to, amount)),
40  };
```

The two correct versions: row locks and SERIALIZABLE.

## 6. `api/app.js`

The web addresses.

**Lines 1–3**

```js
1  import express from 'express';
2  import { purchase } from './purchase.js';
3  import { transfer } from './transfer.js';
```

The web framework and the two sets of strategies.

**Line 5**

```js
5  const isPositiveInt = (value) => Number.isInteger(value) && value > 0 && value <= 1_000_000;
```

Accepts whole numbers from 1 to one million. Without this check, a negative quantity would add stock.

**Lines 7–11**

```js
 7  // POST /<strategy>/purchase and POST /<strategy>/transfer
 8  // 201 = done, 409 = refused (sold out / not enough money), 400 = bad input.
 9  export function createApp(pool) {
10    const app = express();
11    app.use(express.json());
```

Creates the app. The strategy is part of the address, so all versions can be compared on one running server.

**Lines 13–15**

```js
13    app.post('/:strategy/purchase', async (req, res) => {
14      const run = Object.hasOwn(purchase, req.params.strategy) && purchase[req.params.strategy];
15      if (!run) return res.status(404).json({ error: 'unknown strategy' });
```

Finds the requested version. `Object.hasOwn` makes sure that built-in names such as `constructor` are not accepted as a strategy.

**Lines 16–19**

```js
16      const { productId, quantity } = req.body ?? {};
17      if (!isPositiveInt(productId) || !isPositiveInt(quantity)) {
18        return res.status(400).json({ error: 'productId and quantity must be positive whole numbers' });
19      }
```

Checks the input. `?? {}` covers a request without a body.

**Lines 20–22**

```js
20      const result = await run(pool, productId, quantity);
21      res.status(result.ok ? 201 : 409).json(result);
22    });
```

Runs the purchase. 201 means sold, 409 ("conflict") means refused.

**Lines 24–33**

```js
24    app.post('/:strategy/transfer', async (req, res) => {
25      const run = Object.hasOwn(transfer, req.params.strategy) && transfer[req.params.strategy];
26      if (!run) return res.status(404).json({ error: 'unknown strategy' });
27      const { from, to, amount } = req.body ?? {};
28      if (![from, to, amount].every(isPositiveInt)) {
29        return res.status(400).json({ error: 'from, to and amount must be positive whole numbers' });
30      }
31      const result = await run(pool, from, to, amount);
32      res.status(result.ok ? 201 : 409).json(result);
33    });
```

The same steps for transfers.

**Lines 35–40**

```js
35    app.use((err, req, res, next) => {
36      if (res.headersSent) return next(err);
37      const status = err.status ?? 500;
38      if (status >= 500) console.error(err.message);
39      res.status(status).json({ error: status >= 500 ? 'internal error' : err.message });
40    });
```

The error handler: details go to the console, the client only gets a general message.

**Lines 41–42**

```js
41    return app;
42  }
```

Gives the finished app back.

## 7. `api/server.js`

Starts the API on its own, for trying it by hand.

**Lines 1–2**

```js
1  import { createApp } from './app.js';
2  import { createPool, setupDatabase } from './db.js';
```

Loads the app and the database functions.

**Lines 4–10**

```js
 4  await setupDatabase();
 5  const pool = createPool();
 6  const port = Number(process.env.PORT || 3002);
 7  const server = createApp(pool).listen(port, (err) => {
 8    if (err) throw err;
 9    console.log(`shop + bank API on http://localhost:${port}`);
10  });
```

Prepares the tables, opens the pool and starts listening.

**Lines 12–18**

```js
12  process.on('SIGINT', () => {
13    server.close(async () => {
14      await pool.end();
15      process.exit(0);
16    });
17    server.closeIdleConnections();
18  });
```

Ctrl+C closes the server and the pool properly.

## 8. `fuzzer/linearizable.js`

Decides whether a result was possible at all.

**Lines 1–11**

```js
 1  // The heart of the project: was what the API did POSSIBLE at all?
 2  //
 3  // All requests of a batch are in flight together, so they may take effect in
 4  // any order. The result is correct if at least ONE order, run one request at a
 5  // time against a simple model, gives every response we saw AND the final
 6  // database state we saw. If no order does, the requests interfered.
 7  //
 8  //   model.apply(state, op) -> { state, ok }   the rules, with no concurrency
 9  //   model.key(state)       -> string          equal strings mean equal states
10  //
11  // Returns the order (a list of op indexes) or null if there is none.
```

The idea in words. Researchers call this property "linearizability".

**Lines 12–15**

```js
12  export function findValidOrder(model, initial, ops, responses, final) {
13    const finalKey = model.key(final);
14    const deadEnds = new Set();
15    const order = [];
```

`finalKey` is the state we must arrive at. `deadEnds` remembers situations that are already known to fail. `order` is the order being tried.

**Lines 17–18**

```js
17    function search(state, doneMask) {
18      if (order.length === ops.length) return model.key(state) === finalKey;
```

A search that tries one operation after another. If all operations are used, the order is valid only if the model ended in exactly the state seen in the database.

**Lines 19–20**

```js
19      const here = `${doneMask}|${model.key(state)}`;
20      if (deadEnds.has(here)) return false;
```

`doneMask` is a number whose bits say which operations are used: bit 0 for the first, bit 1 for the second. If the same set of operations led to the same state before and failed, it will fail again. This shortcut keeps the search fast.

**Lines 21–22**

```js
21      for (let i = 0; i < ops.length; i++) {
22        if (doneMask & (1 << i)) continue;
```

Tries every operation that is not used yet. `1 << i` is the number with only bit `i` set.

**Lines 23–24**

```js
23        const next = model.apply(state, ops[i]);
24        if (next.ok !== responses[i]) continue;
```

Asks the model what would happen. If its answer differs from what the API really said, this operation cannot come next.

**Lines 25–28**

```js
25        order.push(i);
26        if (search(next.state, doneMask | (1 << i))) return true;
27        order.pop();
28      }
```

Tries it and continues with the rest. If that leads nowhere, take it back and try the next one.

**Lines 29–31**

```js
29      deadEnds.add(here);
30      return false;
31    }
```

Nothing worked from here, so remember that.

**Lines 33–34**

```js
33    return search(initial, 0) ? order : null;
34  }
```

Starts with nothing done. The result is the valid order or `null`, and `null` means a race condition.

## 9. `fuzzer/targets.js`

Describes each endpoint to the fuzzer.

**Line 1**

```js
1  import * as fc from 'fast-check';
```

Version 5 of fast-check has no default export, so `* as fc` is needed (bug 1 in the bug log).

**Lines 3–8**

```js
3  // Everything the fuzzer must know about an endpoint:
4  //   scenario  how to invent a random starting state and random requests
5  //   reset     put the starting state into MySQL
6  //   read      read the final state straight from MySQL (never through the API)
7  //   body      turn an operation into an HTTP request body
8  //   model     the correct behaviour with one request at a time
```

The five things each target provides.

**Line 10**

```js
10  const small = (min, max) => fc.integer({ min, max });
```

A generator of random whole numbers. Small numbers on purpose: collisions are likely when the stock is nearly used up.

**Lines 12–16**

```js
12  const purchase = {
13    scenario: fc.record({
14      initial: fc.record({ stock: small(0, 8) }).map(({ stock }) => ({ stock, sold: 0 })),
15      ops: fc.array(fc.record({ quantity: small(1, 4) }), { minLength: 1, maxLength: 8 }),
16    }),
```

Random scenarios: stock from 0 to 8 and 1 to 8 purchases of 1 to 4 items. `map` adds the starting value `sold: 0`.

**Lines 18–21**

```js
18    async reset(db, { stock }) {
19      await db.query('DELETE FROM orders');
20      await db.query('REPLACE INTO products (id, stock) VALUES (1, ?)', [stock]);
21    },
```

Puts the starting state into MySQL. `REPLACE` overwrites the row if it exists.

**Lines 23–27**

```js
23    async read(db) {
24      const [[{ stock }]] = await db.query('SELECT stock FROM products WHERE id = 1');
25      const [[{ sold }]] = await db.query('SELECT COALESCE(SUM(quantity), 0) AS sold FROM orders');
26      return { stock, sold: Number(sold) };
27    },
```

Reads the final state directly from MySQL. The API is what we are testing, so it is not trusted to report its own result. `COALESCE` turns "no orders" into 0, and `Number` is needed because MySQL returns sums as text.

**Lines 29–30**

```js
29    body: ({ quantity }) => ({ productId: 1, quantity }),
30    describe: ({ quantity }) => `buy ${quantity}`,
```

How to turn an operation into a request, and into words for the report.

**Lines 32–39**

```js
32    model: {
33      apply({ stock, sold }, { quantity }) {
34        if (stock < quantity) return { state: { stock, sold }, ok: false };
35        return { state: { stock: stock - quantity, sold: sold + quantity }, ok: true };
36      },
37      key: ({ stock, sold }) => `${stock},${sold}`,
38    },
39  };
```

The correct rules in five lines, with no database and no concurrency. This is what "correct" means in this project. `key` turns a state into text so that states can be compared.

**Line 41**

```js
41  const ACCOUNTS = 3;
```

Few accounts, so that transfers collide often.

**Lines 43–50**

```js
43  const transfer = {
44    scenario: fc.record({
45      initial: fc.array(small(0, 20), { minLength: ACCOUNTS, maxLength: ACCOUNTS }),
46      ops: fc.array(
47        fc.record({ from: small(1, ACCOUNTS), to: small(1, ACCOUNTS), amount: small(1, 10) }),
48        { minLength: 1, maxLength: 8 },
49      ),
50    }),
```

Random scenarios: three balances and 1 to 8 transfers. Sender and receiver may be the same, because that is a typical forgotten case.

**Lines 52–55**

```js
52    async reset(db, balances) {
53      const rows = balances.map((balance, i) => [i + 1, balance]);
54      await db.query('REPLACE INTO accounts (id, balance) VALUES ?', [rows]);
55    },
```

Saves the three balances. `VALUES ?` with a list inserts several rows at once.

**Lines 57–60**

```js
57    async read(db) {
58      const [rows] = await db.query('SELECT balance FROM accounts WHERE id <= ? ORDER BY id', [ACCOUNTS]);
59      return rows.map((row) => row.balance);
60    },
```

Reads the balances back in a fixed order.

**Lines 62–63**

```js
62    body: (op) => op,
63    describe: ({ from, to, amount }) => `move ${amount} from #${from} to #${to}`,
```

The operation already looks like the request body.

**Lines 65–75**

```js
65    model: {
66      apply(balances, { from, to, amount }) {
67        if (from === to || balances[from - 1] < amount) return { state: balances, ok: false };
68        const state = [...balances];
69        state[from - 1] -= amount;
70        state[to - 1] += amount;
71        return { state, ok: true };
72      },
73      key: (balances) => balances.join(','),
74    },
75  };
```

The correct rules for a transfer. `[...balances]` copies the list first, because changing the original would corrupt the other branches of the search.

**Line 77**

```js
77  export const targets = { purchase, transfer };
```

Makes both targets available by name.

## 10. `fuzzer/fuzz.js`

Runs the random scenarios and reports the smallest failure.

**Lines 1–3**

```js
1  import * as fc from 'fast-check';
2  import { findValidOrder } from './linearizable.js';
3  import { targets } from './targets.js';
```

The library and our two files.

**Lines 5–13**

```js
 5  // Sends every operation at the same time and collects the answers.
 6  async function sendTogether(baseUrl, strategy, targetName, ops) {
 7    const { body } = targets[targetName];
 8    return Promise.all(ops.map(async (op) => {
 9      const res = await fetch(`${baseUrl}/${strategy}/${targetName}`, {
10        method: 'POST',
11        headers: { 'content-type': 'application/json' },
12        body: JSON.stringify(body(op)),
13      });
```

Sends all requests at once with `Promise.all`, without waiting for one before sending the next. This is what creates the race.

**Lines 14–18**

```js
14      await res.text();
15      if (res.status !== 201 && res.status !== 409) throw new Error(`unexpected HTTP ${res.status}`);
16      return res.status === 201;
17    }));
18  }
```

Reads the answer to the end so the connection can be used again. Anything other than 201 or 409 is a crash, not a race, and is reported as an error.

**Lines 20–32**

```js
20  // fast-check 5 only offers assert(), which throws a text message on failure.
21  // We want the details as data, so a small plugin hands them over and
22  // noDefaultPlugins switches the built-in "throw a message" reporter off.
23  async function check(property, params) {
24    let details;
25    const collect = () => ({
26      onAllRunsComplete(runDetails) {
27        details = runDetails;
28      },
29    });
30    await fc.assert(property, { ...params, noDefaultPlugins: true, plugins: [collect] });
31    return details;
32  }
```

A small plugin that hands over the result as data (bug 2 in the bug log). Without `noDefaultPlugins`, the library would throw a text message instead.

**Lines 34–38**

```js
34  // Fuzzes one endpoint.
35  //   runs     how many random scenarios to try
36  //   repeats  how often to replay each scenario. A race depends on timing, so one
37  //            clean pass proves little. This also keeps shrinking honest.
38  export async function fuzz({ baseUrl, db, target: targetName, strategy, runs = 100, repeats = 5, seed }) {
```

The options. `repeats` matters most: the same requests may pass four times and fail the fifth.

**Lines 39–42**

```js
39    const target = targets[targetName];
40    let requests = 0;
41    let evidence = null;
42    let crash = null;
```

Counters, and a place for the evidence.

**Lines 44–46**

```js
44    const property = fc.asyncProperty(target.scenario, async ({ initial, ops }) => {
45      for (let i = 0; i < repeats; i++) {
46        await target.reset(db, initial);
```

The property: "for every scenario, the result is possible". Each scenario is replayed several times from a fresh starting state.

**Lines 47–53**

```js
47        let responses;
48        try {
49          responses = await sendTogether(baseUrl, strategy, targetName, ops);
50        } catch (err) {
51          crash = err;
52          throw err;
53        }
```

Sends the requests. If that fails, the error is kept in `crash` so it can be told apart from a race.

**Lines 54–64**

```js
54        requests += ops.length;
55        const final = await target.read(db);
56        if (!findValidOrder(target.model, initial, ops, responses, final)) {
57          // fast-check keeps shrinking after this, so the last evidence we
58          // store belongs to the smallest failing scenario.
59          evidence = { initial, ops, responses, final };
60          return false;
61        }
62      }
63      return true;
64    });
```

Counts the requests, reads the final state, and asks the checker. If no valid order exists, save the evidence and return `false`, which means "property broken". fast-check then tries smaller and smaller versions of the scenario.

**Lines 66–68**

```js
66    const result = await check(property, { numRuns: runs, seed });
67    // A crash (server down, HTTP 500) is not a race. Report it as what it is.
68    if (crash) throw crash;
```

Runs everything. `seed` makes the random scenarios repeatable. A crash is thrown as an error.

**Lines 69–79**

```js
69    return {
70      target: targetName,
71      strategy,
72      raceFound: result.failed,
73      scenarios: result.numRuns,
74      shrinks: result.numShrinks,
75      requests,
76      seed: result.seed,
77      evidence,
78    };
79  }
```

All numbers for the report.

**Lines 81–91**

```js
81  export function explain({ target: targetName, evidence }) {
82    if (!evidence) return 'no race found';
83    const { describe } = targets[targetName];
84    const { initial, ops, responses, final } = evidence;
85    return [
86      `  start:   ${JSON.stringify(initial)}`,
87      ...ops.map((op, i) => `  request: ${describe(op)} -> ${responses[i] ? '201 accepted' : '409 refused'}`),
88      `  end:     ${JSON.stringify(final)}`,
89      '  No one-at-a-time order of these requests can give this result.',
90    ].join('\n');
91  }
```

Turns the evidence into the text you see in the terminal.

## 11. `fuzzer/harness.js`

Starts and stops everything around a fuzzing session.

**Lines 1–2**

```js
1  import { createApp } from '../api/app.js';
2  import { createPool, setupDatabase } from '../api/db.js';
```

The app and the database functions.

**Lines 4–9**

```js
4  // Starts the API on a free port with its own connection pool, plus a second
5  // pool for the fuzzer, and cleans both up afterwards.
6  export async function withApi(work) {
7    await setupDatabase();
8    const apiPool = createPool();
9    const db = createPool();
```

Uses separate connections for the API and the fuzzer, so they cannot influence each other.

**Lines 10–12**

```js
10    const server = await new Promise((resolve, reject) => {
11      const s = createApp(apiPool).listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
12    });
```

Starts the server on a free port (`0` = "pick one") and waits until it is ready.

**Lines 13–14**

```js
13    try {
14      return await work({ baseUrl: `http://127.0.0.1:${server.address().port}`, db });
```

Does the work and hands over the address and the database.

**Lines 15–21**

```js
15    } finally {
16      server.closeAllConnections();
17      await new Promise((resolve) => server.close(resolve));
18      await apiPool.end();
19      await db.end();
20    }
21  }
```

Closes everything, even after an error.

## 12. `fuzzer/cli.js`

The `npm run fuzz` command.

**Lines 1–5**

```js
1  import { parseArgs } from 'node:util';
2  import { purchase } from '../api/purchase.js';
3  import { transfer } from '../api/transfer.js';
4  import { explain, fuzz } from './fuzz.js';
5  import { withApi } from './harness.js';
```

Node's built-in reader for command-line options, plus our parts.

**Lines 7–15**

```js
 7  const { values } = parseArgs({
 8    options: {
 9      target: { type: 'string', default: 'purchase' },
10      strategy: { type: 'string', default: 'no-transaction' },
11      runs: { type: 'string', default: '100' },
12      repeats: { type: 'string', default: '5' },
13      seed: { type: 'string' },
14    },
15  });
```

The options and their default values.

**Lines 17–22**

```js
17  const strategies = { purchase, transfer }[values.target];
18  if (!strategies || !Object.hasOwn(strategies, values.strategy)) {
19    console.error(`Use --target purchase --strategy ${Object.keys(purchase).join(' | ')}`);
20    console.error(`or  --target transfer --strategy ${Object.keys(transfer).join(' | ')}`);
21    process.exit(2);
22  }
```

Checks that the chosen version exists. If not, it prints what is allowed. Exit code 2 means "used incorrectly".

**Lines 24–31**

```js
24  const result = await withApi((api) => fuzz({
25    ...api,
26    target: values.target,
27    strategy: values.strategy,
28    runs: Number(values.runs),
29    repeats: Number(values.repeats),
30    seed: values.seed === undefined ? undefined : Number(values.seed),
31  }));
```

Runs the fuzzer with these options.

**Lines 33–36**

```js
33  console.log(`${result.requests} requests, ${result.scenarios} scenarios, seed ${result.seed}`);
34  console.log(result.raceFound ? `RACE FOUND (after ${result.shrinks} shrinks)` : 'No race found');
35  if (result.raceFound) console.log(explain(result));
36  process.exitCode = result.raceFound ? 1 : 0;
```

Prints the result. Exit code 1 for "race found" lets automatic build systems notice it.

## 13. `fuzzer/demo.js`

The `npm run demo` command: tests everything and prints a table.

**Lines 1–5**

```js
1  // Fuzzes every strategy of both endpoints and prints one table.
2  import { purchase } from '../api/purchase.js';
3  import { transfer } from '../api/transfer.js';
4  import { explain, fuzz } from './fuzz.js';
5  import { withApi } from './harness.js';
```

Loads both endpoints and the fuzzer.

**Lines 7–17**

```js
 7  const results = await withApi(async (api) => {
 8    const all = [];
 9    for (const [target, strategies] of Object.entries({ purchase, transfer })) {
10      for (const strategy of Object.keys(strategies)) {
11        const started = performance.now();
12        const result = await fuzz({ ...api, target, strategy });
13        all.push({ ...result, seconds: ((performance.now() - started) / 1000).toFixed(1) });
14      }
15    }
16    return all;
17  });
```

Goes through both endpoints and all their versions, one after another, and measures the time.

**Lines 19–22**

```js
19  for (const result of results.filter((r) => r.raceFound)) {
20    console.log(`\n${result.target} / ${result.strategy}: smallest failing example`);
21    console.log(explain(result));
22  }
```

Prints the smallest failing example for each broken version.

**Lines 23–26**

```js
23  console.log();
24  console.table(results.map(({ target, strategy, raceFound, scenarios, requests, seconds }) => ({
25    endpoint: target, strategy, result: raceFound ? 'RACE FOUND' : 'no race found', scenarios, requests, seconds,
26  })));
```

Prints the summary table.

## 14. `tests/linearizable.test.js`

Tests for the checker itself, without a database.

**Lines 1–8**

```js
1  // Pure logic: no database needed.
2  import test from 'node:test';
3  import assert from 'node:assert/strict';
4  import { findValidOrder } from '../fuzzer/linearizable.js';
5  import { targets } from '../fuzzer/targets.js';
6
7  const { model } = targets.purchase;
8  const buy = (quantity) => ({ quantity });
```

Loads the checker and the purchase rules.

**Lines 10–13**

```js
10  test('two buyers of the last item: one wins, one loses is fine', () => {
11    const order = findValidOrder(model, { stock: 1, sold: 0 }, [buy(1), buy(1)], [false, true], { stock: 0, sold: 1 });
12    assert.deepEqual(order, [1, 0]);
13  });
```

A correct result must be accepted. The first answer was "refused", so the valid order is the second buyer first: `[1, 0]`.

**Lines 15–17**

```js
15  test('two buyers of the last item: both winning is impossible', () => {
16    assert.equal(findValidOrder(model, { stock: 1, sold: 0 }, [buy(1), buy(1)], [true, true], { stock: 0, sold: 2 }), null);
17  });
```

The classic race must be rejected.

**Lines 19–22**

```js
19  test('a lost update is caught even though stock never goes negative', () => {
20    // 10 in stock, two sales of 1, but stock says 9.
21    assert.equal(findValidOrder(model, { stock: 10, sold: 0 }, [buy(1), buy(1)], [true, true], { stock: 9, sold: 2 }), null);
22  });
```

A harder one: the stock never goes below zero, but one sale is missing from it. A simple "stock >= 0" check would miss this.

**Lines 24–27**

```js
24  test('a wrong refusal is caught even though the totals add up', () => {
25    // 5 in stock, yet a purchase of 1 was refused while only 1 was sold.
26    assert.equal(findValidOrder(model, { stock: 5, sold: 0 }, [buy(1), buy(1)], [true, false], { stock: 4, sold: 1 }), null);
27  });
```

Harder still: the totals add up, but a customer was refused although there was stock. Only the search for a valid order finds this.

## 15. `tests/fuzz.test.js`

Tests the whole system against MySQL.

**Lines 1–9**

```js
1  // Needs MySQL running.
2  import test from 'node:test';
3  import assert from 'node:assert/strict';
4  import { purchase } from '../api/purchase.js';
5  import { transfer } from '../api/transfer.js';
6  import { fuzz } from '../fuzzer/fuzz.js';
7  import { withApi } from '../fuzzer/harness.js';
8
9  const BUGGY = new Set(['no-transaction', 'read-committed', 'repeatable-read']);
```

Loads everything and lists the versions that must fail.

**Lines 11–23**

```js
11  test('every strategy behaves as documented', async (t) => {
12    await withApi(async (api) => {
13      for (const [target, strategies] of Object.entries({ purchase, transfer })) {
14        for (const strategy of Object.keys(strategies)) {
15          const expected = BUGGY.has(strategy);
16          await t.test(`${target}/${strategy}: ${expected ? 'race is found' : 'no race'}`, async () => {
17            const result = await fuzz({ ...api, target, strategy, runs: expected ? 100 : 25 });
18            assert.equal(result.raceFound, expected, JSON.stringify(result.evidence));
19          });
20        }
21      }
22    });
23  });
```

For each version: a race MUST be found in the buggy ones and must NOT be found in the fixed ones. The first half proves that the fuzzer works.

**Lines 25–34**

```js
25  test('the API rejects bad input and unknown strategies', async () => {
26    await withApi(async ({ baseUrl }) => {
27      const post = (path, body) => fetch(baseUrl + path, {
28        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
29      });
30      assert.equal((await post('/row-lock/purchase', { productId: 1, quantity: -1 })).status, 400);
31      assert.equal((await post('/row-lock/transfer', { from: 1, to: 2, amount: 1.5 })).status, 400);
32      assert.equal((await post('/constructor/purchase', { productId: 1, quantity: 1 })).status, 404);
33    });
34  });
```

Negative and fractional numbers and unknown strategies.
