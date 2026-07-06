import { Hono } from 'hono';
import { notImplemented } from '../lib/http.js';

/**
 * Feature 10 — MLS-style ingestion + dedup.
 *
 * Accept a mock RESO-ish feed (see infra/sample-feed.json), normalize each
 * record to the Finnever domain, run entity resolution (block on geohash +
 * normalized address, fuzzy-match), and idempotently upsert to a canonical
 * listing keyed by (source_mls, source_key). Emit listing.created / .price_changed
 * / .status_changed for downstream fan-out.
 *
 * See docs/features/10-mls-ingestion-dedup.md.
 */
export const ingest = new Hono();

ingest.post('/mls', (c) =>
  notImplemented(c, 'MLS feed ingestion + dedup (Feature 10)', 'docs/features/10-mls-ingestion-dedup.md'),
);
