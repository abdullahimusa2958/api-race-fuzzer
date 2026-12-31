import { inTransaction } from './transaction.js';

// Moving money between two accounts. Same idea as purchase.js, but two rows
// are involved, so the ORDER in which rows are locked matters too.

const REFUSED = { ok: false };
const MOVED = { ok: true };

async function setBalance(db, id, balance) {
  await db.execute('UPDATE accounts SET balance = ? WHERE id = ?', [balance, id]);
}

async function move(db, from, to, amount, lock = '') {
  // ORDER BY id makes every transfer lock its rows in the same order,
  // so A->B and B->A cannot each hold the row the other one needs.
  const [rows] = await db.execute(
    `SELECT id, balance FROM accounts WHERE id IN (?, ?) ORDER BY id ${lock}`,
    [from, to],
  );
  const balance = new Map(rows.map((row) => [row.id, row.balance]));
  if (from === to || balance.size !== 2 || balance.get(from) < amount) return REFUSED;
  await setBalance(db, from, balance.get(from) - amount);
  await setBalance(db, to, balance.get(to) + amount);
  return MOVED;
}

export const transfer = {
  // BUGGY: reads and writes are separate, so updates overwrite each other.
  'no-transaction': (pool, from, to, amount) => move(pool, from, to, amount),
  // STILL BUGGY: see purchase.js.
  'read-committed': (pool, from, to, amount) =>
    inTransaction(pool, 'READ COMMITTED', (db) => move(db, from, to, amount)),
  'repeatable-read': (pool, from, to, amount) =>
    inTransaction(pool, 'REPEATABLE READ', (db) => move(db, from, to, amount)),
  // FIXED.
  'row-lock': (pool, from, to, amount) =>
    inTransaction(pool, 'READ COMMITTED', (db) => move(db, from, to, amount, 'FOR UPDATE')),
  serializable: (pool, from, to, amount) =>
    inTransaction(pool, 'SERIALIZABLE', (db) => move(db, from, to, amount)),
};
