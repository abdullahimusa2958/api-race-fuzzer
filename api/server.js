import { createApp } from './app.js';
import { createPool, setupDatabase } from './db.js';

await setupDatabase();
const pool = createPool();
const port = Number(process.env.PORT || 3002);
const server = createApp(pool).listen(port, (err) => {
  if (err) throw err;
  console.log(`shop + bank API on http://localhost:${port}`);
});

process.on('SIGINT', () => {
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  server.closeIdleConnections();
});
