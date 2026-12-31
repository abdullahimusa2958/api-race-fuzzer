import { DATABASE, setupDatabase } from './db.js';

await setupDatabase();
console.log(`Database "${DATABASE}" is ready.`);
