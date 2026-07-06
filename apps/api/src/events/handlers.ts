import { bus } from './bus.js';

/**
 * Register consumers on the bus. This is the fan-out map: one published event
 * triggers many independent reactions. Right now most reactions are TODO stubs
 * that just log — implementing them is the point of several features.
 */
export function registerConsumers(): void {
  // Always-on observability: log everything crossing the bus.
  bus.subscribe('*', (e) => {
    console.log(`[event] ${e.type} key=${e.key} v${e.version}`);
  });

  // Feature 02 — ClickHouse ingestion pipeline.
  // TODO: batch + idempotently insert these into ClickHouse (listing_views / lead_events).
  bus.subscribe('listing.viewed', () => {
    // docs/features/02-clickhouse-ingestion.md
  });
  bus.subscribe('lead.captured', () => {
    // docs/features/02-clickhouse-ingestion.md
  });
  bus.subscribe('lead.scored', () => {
    // docs/features/02-clickhouse-ingestion.md
  });

  // Feature 05 — AI lead triage. Score the lead, emit lead.scored, route to an agent.
  // TODO: call Claude Haiku + rules, then bus.publish(makeEvent('lead.scored', ...)).
  bus.subscribe('lead.captured', () => {
    // docs/features/05-ai-lead-triage.md
  });

  // Feature 08 — Saved-search matcher. On a new listing, re-evaluate standing queries.
  // TODO: match listing against saved_searches.criteria, notify matching users.
  bus.subscribe('listing.created', () => {
    // docs/features/08-saved-search-notifications.md
  });
}
