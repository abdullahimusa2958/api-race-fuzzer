// MySQL picks a victim when transactions block each other in a circle.
// The victim is rolled back, and the correct reaction is simply to try again.
const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

export async function inTransaction(pool, isolation, work, maxAttempts = 10) {
  for (let attempt = 1; ; attempt++) {
    const db = await pool.getConnection();
    try {
      // This applies only to the next transaction on this connection.
      await db.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
      await db.beginTransaction();
      const result = await work(db);
      await db.commit();
      return result;
    } catch (err) {
      await db.rollback();
      if (!RETRYABLE.has(err.code) || attempt >= maxAttempts) throw err;
    } finally {
      db.release();
    }
    // Random pause, so the same transactions do not collide again in step.
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 5 * attempt));
  }
}
