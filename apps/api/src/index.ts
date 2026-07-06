import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { env } from './env.js';
import { pool } from './db/postgres.js';
import { pingClickHouse } from './db/clickhouse.js';
import { bus } from './events/bus.js';
import { registerConsumers } from './events/handlers.js';
import { hasAnthropicKey } from './lib/anthropic.js';

import { listings } from './routes/listings.js';
import { search } from './routes/search.js';
import { leads } from './routes/leads.js';
import { track } from './routes/track.js';
import { analytics } from './routes/analytics.js';
import { ai } from './routes/ai.js';
import { savedSearches } from './routes/saved-searches.js';
import { ingest } from './routes/ingest.js';

const app = new Hono();

app.use('*', logger());
app.use('*', cors()); // dev-permissive; lock down origins for a real deploy

app.get('/', (c) =>
  c.json({
    name: 'finnever-api',
    ok: true,
    docs: 'See TODO.md for the 10 features to build.',
  }),
);

app.get('/health', async (c) => {
  const pg = await pool
    .query('SELECT 1')
    .then(() => true)
    .catch(() => false);
  const ch = await pingClickHouse();
  return c.json({
    ok: pg,
    postgres: pg,
    clickhouse: ch,
    eventBus: env.eventBus.driver,
    anthropicConfigured: hasAnthropicKey,
  });
});

// Working vertical slice
app.route('/listings', listings);
app.route('/leads', leads);
app.route('/events', track);

// TODO feature surfaces (return 501 with a pointer to their guide until built)
app.route('/search', search);
app.route('/analytics', analytics);
app.route('/ai', ai);
app.route('/saved-searches', savedSearches);
app.route('/ingest', ingest);

registerConsumers();
await bus.start();

serve({ fetch: app.fetch, port: env.apiPort }, (info) => {
  console.log(`🏠  finnever-api on http://localhost:${info.port}`);
  console.log(`    event bus: ${env.eventBus.driver}   anthropic: ${hasAnthropicKey ? 'configured' : 'not set'}`);
});

export type AppType = typeof app;
