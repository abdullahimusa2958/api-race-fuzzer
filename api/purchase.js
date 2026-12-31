import { inTransaction } from './transaction.js';

// Six ways to write "buy `quantity` of a product if enough are in stock".
// Each returns { ok: true } or { ok: false }. The first three are WRONG.

const SOLD_OUT = { ok: false };
const SOLD = { ok: true };

// The shared read -> check -> write steps. `lock` is added to the SELECT.
async function readCheckWrite(db, productId, quantity, lock = '') {
  const [[product]] = await db.execute(`SELECT stock FROM products WHERE id = ? ${lock}`, [productId]);
  if (!product || product.stock < quantity) return SOLD_OUT;
  await db.execute('UPDATE products SET stock = ? WHERE id = ?', [product.stock - quantity, productId]);
  await db.execute('INSERT INTO orders (product_id, quantity) VALUES (?, ?)', [productId, quantity]);
  return SOLD;
}

export const purchase = {
  // BUGGY: no transaction. Two requests both read stock = 1 and both sell it.
  'no-transaction': (pool, id, qty) => readCheckWrite(pool, id, qty),

  // STILL BUGGY: a transaction alone does not stop others from reading the same stock.
  'read-committed': (pool, id, qty) =>
    inTransaction(pool, 'READ COMMITTED', (db) => readCheckWrite(db, id, qty)),

  // STILL BUGGY: MySQL's default level. The plain SELECT reads a snapshot and takes no lock.
  'repeatable-read': (pool, id, qty) =>
    inTransaction(pool, 'REPEATABLE READ', (db) => readCheckWrite(db, id, qty)),

  // FIXED: FOR UPDATE locks the row, so the second buyer waits and then reads the new stock.
  'row-lock': (pool, id, qty) =>
    inTransaction(pool, 'READ COMMITTED', (db) => readCheckWrite(db, id, qty, 'FOR UPDATE')),

  // FIXED: SERIALIZABLE makes the SELECT take a shared lock. Colliding buyers
  // deadlock, MySQL cancels one of them, and inTransaction() tries it again.
  serializable: (pool, id, qty) =>
    inTransaction(pool, 'SERIALIZABLE', (db) => readCheckWrite(db, id, qty)),

  // FIXED: check and write in one statement, so there is no gap to race in.
  'atomic-update': (pool, id, qty) =>
    inTransaction(pool, 'READ COMMITTED', async (db) => {
      const [result] = await db.execute(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [qty, id, qty],
      );
      if (result.affectedRows === 0) return SOLD_OUT;
      await db.execute('INSERT INTO orders (product_id, quantity) VALUES (?, ?)', [id, qty]);
      return SOLD;
    }),
};
