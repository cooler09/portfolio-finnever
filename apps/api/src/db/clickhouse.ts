import { createClient } from '@clickhouse/client';
import { env } from '../env.js';

/**
 * ClickHouse client (HTTP interface on :8123). Used by the analytics endpoints
 * (Feature 02/03). Kept separate from Postgres on purpose: OLTP vs OLAP are
 * complementary stores, bridged by the event stream.
 */
export const clickhouse = createClient({
  url: env.clickhouse.url,
  username: env.clickhouse.user,
  password: env.clickhouse.password,
  database: env.clickhouse.database,
});

export async function pingClickHouse(): Promise<boolean> {
  try {
    const res = await clickhouse.ping();
    return res.success;
  } catch {
    return false;
  }
}
