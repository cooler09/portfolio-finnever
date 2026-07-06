import { Hono } from 'hono';
import { notImplemented } from '../lib/http.js';

/**
 * Feature 02/03 — Analytics (ClickHouse).
 *
 * These endpoints power the SvelteKit agent dashboard. Implement them by
 * querying ClickHouse (`finnever_analytics.listing_views` / `lead_events`),
 * ideally against a pre-aggregated rollup you build in Feature 02.
 *
 * See docs/features/02-clickhouse-ingestion.md and
 *     docs/features/03-svelte-agent-dashboard.md.
 */
export const analytics = new Hono();

const DOC = 'docs/features/02-clickhouse-ingestion.md';

// Views per listing per day, for the sparkline on the dashboard.
analytics.get('/listings/:id/views', (c) =>
  notImplemented(c, 'listing view timeseries (Feature 02/03)', DOC),
);

// Portfolio summary for an agent: total views, leads, conversion rate.
analytics.get('/agents/:id/summary', (c) =>
  notImplemented(c, 'agent analytics summary (Feature 03)', DOC),
);

// Lead funnel by source/channel over a window.
analytics.get('/leads/funnel', (c) => notImplemented(c, 'lead funnel (Feature 03)', DOC));
