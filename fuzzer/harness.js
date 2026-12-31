import { createApp } from '../api/app.js';
import { createPool, setupDatabase } from '../api/db.js';

// Starts the API on a free port with its own connection pool, plus a second
// pool for the fuzzer, and cleans both up afterwards.
export async function withApi(work) {
  await setupDatabase();
  const apiPool = createPool();
  const db = createPool();
  const server = await new Promise((resolve, reject) => {
    const s = createApp(apiPool).listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  try {
    return await work({ baseUrl: `http://127.0.0.1:${server.address().port}`, db });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await apiPool.end();
    await db.end();
  }
}
