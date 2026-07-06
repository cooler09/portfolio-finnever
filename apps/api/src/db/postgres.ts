import pg from 'pg';
import { env } from '../env.js';

/**
 * Single shared pool. In a real deployment you'd front this with PgBouncer for
 * connection pooling (a common interview topic — edge/serverless + Postgres
 * connections don't mix without a pooler).
 */
export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 10 });

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params as never);
}

export async function closePool(): Promise<void> {
  await pool.end();
}
