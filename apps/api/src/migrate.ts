import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { pool, closePool } from './db/postgres.js';
import { clickhouse } from './db/clickhouse.js';

/**
 * Apply the schema files to Postgres and ClickHouse.
 *
 * Docker auto-runs these on a fresh volume, so `migrate` is mainly for
 * re-applying against an already-running DB. Everything is IF NOT EXISTS, so
 * it's safe to run repeatedly.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

async function migratePostgres() {
  const sql = await readFile(resolve(root, 'infra/postgres/01_schema.sql'), 'utf8');
  await pool.query(sql); // pg runs multi-statement scripts in one simple query
  console.log('✓ postgres schema applied');
}

async function migrateClickHouse() {
  const sql = await readFile(resolve(root, 'infra/clickhouse/01_schema.sql'), 'utf8');
  const statements = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await clickhouse.command({ query: statement });
  }
  console.log('✓ clickhouse schema applied');
}

async function main() {
  await migratePostgres();
  await migrateClickHouse();
  await closePool();
  await clickhouse.close();
  console.log('migrate: done');
}

main().catch((err) => {
  console.error('migrate failed:', err);
  process.exit(1);
});
