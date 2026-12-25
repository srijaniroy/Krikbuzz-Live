import pg from 'pg';
import fs from 'node:fs';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('Set DATABASE_URL in .env');

const sslEnabled = ['1', 'true', 'yes'].includes((process.env.DB_SSL || '').toLowerCase());
const rejectUnauthorized = (process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false';
const caFile = process.env.DB_SSL_CA_FILE?.trim();
const ca = caFile ? fs.readFileSync(caFile) : undefined;
const pool = new pg.Pool({
  connectionString,
  ssl: sslEnabled ? { rejectUnauthorized, ...(ca && { ca }) } : false,
});

try {
  const { rows } = await pool.query('SELECT current_database() AS database, current_user AS "user"');
  console.log(`Database connection OK: ${rows[0].database} (user ${rows[0].user})`);
} finally {
  await pool.end();
}
