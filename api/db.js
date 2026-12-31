import mysql from 'mysql2/promise';

try {
  process.loadEnvFile();
} catch (err) {
  if (err.code !== 'ENOENT') throw err; // ENOENT is the code for "file not found"
}

const env = process.env;

export const DATABASE = env.MYSQL_DATABASE || 'race_fuzzer';
if (!/^\w+$/.test(DATABASE)) throw new Error('MYSQL_DATABASE may only contain letters, digits and _');

const host = env.MYSQL_HOST || '127.0.0.1';
const isLocal = ['127.0.0.1', '::1', 'localhost'].includes(host);

export const connection = {
  host,
  port: Number(env.MYSQL_PORT || 3306),
  user: env.MYSQL_USER || 'root',
  password: env.MYSQL_PASSWORD || '',
  // Same computer: a simple login is safe. Another computer: encrypt the connection.
  ...(isLocal ? { allowPublicKeyRetrieval: true } : { ssl: {} }),
};

export function createPool() {
  return mysql.createPool({ ...connection, database: DATABASE, connectionLimit: 20 });
}

// Creates the database and tables if they do not exist yet.
export async function setupDatabase() {
  const db = await mysql.createConnection({ ...connection, multipleStatements: true }).catch((err) => {
    throw new Error(`Cannot reach MySQL as "${connection.user}": ${err.message || err.code}\nCheck the MYSQL_ values in your .env file.`);
  });
  try {
    await db.query(`
      CREATE DATABASE IF NOT EXISTS ${DATABASE};
      USE ${DATABASE};
      CREATE TABLE IF NOT EXISTS products (
        id INT PRIMARY KEY,
        stock INT NOT NULL
      ) ENGINE = InnoDB;
      CREATE TABLE IF NOT EXISTS orders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        quantity INT NOT NULL
      ) ENGINE = InnoDB;
      CREATE TABLE IF NOT EXISTS accounts (
        id INT PRIMARY KEY,
        balance INT NOT NULL
      ) ENGINE = InnoDB;
    `);
  } finally {
    await db.end();
  }
}
