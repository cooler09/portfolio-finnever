import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Load the monorepo root .env (apps/api/src/env.ts -> ../../../.env).
const here = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(here, '../../../.env') });
// Also allow a package-local .env to override in dev.
config({ path: resolve(here, '../.env'), override: false });

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const env = {
  apiPort: Number(process.env.API_PORT ?? 8787),

  databaseUrl: required('DATABASE_URL', 'postgres://finnever:finnever@localhost:5432/finnever'),

  clickhouse: {
    url: required('CLICKHOUSE_URL', 'http://localhost:8123'),
    user: required('CLICKHOUSE_USER', 'finnever'),
    password: required('CLICKHOUSE_PASSWORD', 'finnever'),
    database: required('CLICKHOUSE_DB', 'finnever_analytics'),
  },

  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',

  eventBus: {
    driver: (process.env.EVENT_BUS_DRIVER ?? 'memory') as 'memory' | 'kafka',
    kafkaBrokers: (process.env.KAFKA_BROKERS ?? 'localhost:19092').split(','),
  },
} as const;

export const hasAnthropicKey = env.anthropicApiKey.length > 0;
