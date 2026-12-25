import pg from 'pg';
import fs from 'node:fs';

const url = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/krikbuzz';
const sslEnabled = ['1', 'true', 'yes'].includes((process.env.DB_SSL || '').toLowerCase());
const rejectUnauthorized = (process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false';
const caFile = process.env.DB_SSL_CA_FILE?.trim();
const ca = caFile ? fs.readFileSync(caFile) : undefined;
export const pool = new pg.Pool({
  connectionString: url,
  ssl: sslEnabled ? { rejectUnauthorized, ...(ca && { ca }) } : false,
});
export const q = async (text, params) => (await pool.query(text, params)).rows;

export async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      pass_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')));
    CREATE TABLE IF NOT EXISTS balls (
      match_id TEXT NOT NULL, seq INTEGER NOT NULL, cycle INTEGER NOT NULL, data JSONB NOT NULL,
      PRIMARY KEY (match_id, seq));
    CREATE TABLE IF NOT EXISTS predictions (
      match_id TEXT NOT NULL, cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id), bucket TEXT NOT NULL, points INTEGER,
      UNIQUE (match_id, cycle, innings, over_no, user_id));
    CREATE TABLE IF NOT EXISTS chat (
      id SERIAL PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, text TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS commentary (key TEXT PRIMARY KEY, line TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, data JSONB NOT NULL);
  `);
}
