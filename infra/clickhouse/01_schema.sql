-- Finnever — ClickHouse schema (OLAP analytics store).
-- Runs automatically on first `docker compose up`.
--
-- ClickHouse is the append-heavy, column-oriented counterpart to Postgres:
-- listing views, lead events, and search impressions land here and are queried
-- analytically ("views per listing per day", "lead funnel by source").
-- It is NEVER the source of truth — Postgres is.

CREATE DATABASE IF NOT EXISTS finnever_analytics;

-- Raw clickstream of listing detail-page views. High volume, append-only.
CREATE TABLE IF NOT EXISTS finnever_analytics.listing_views
(
    event_id   UUID,
    listing_id UUID,
    session_id String,
    surface    LowCardinality(String),   -- 'web' | 'mobile' | 'dashboard'
    referrer   String,
    occurred_at DateTime64(3, 'UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (listing_id, occurred_at);

-- Lead lifecycle events (captured / scored / status changes).
CREATE TABLE IF NOT EXISTS finnever_analytics.lead_events
(
    event_id    UUID,
    lead_id     UUID,
    listing_id  UUID,
    agent_id    Nullable(UUID),
    event_type  LowCardinality(String),  -- 'captured' | 'scored' | 'status_changed'
    channel     LowCardinality(String),
    intent      LowCardinality(String),
    score       Nullable(UInt8),
    occurred_at DateTime64(3, 'UTC')
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(occurred_at)
ORDER BY (listing_id, occurred_at);

-- ---------------------------------------------------------------------------
-- Feature 02/03 TODO: add a materialized view that rolls listing_views up to
-- a daily-per-listing SummingMergeTree so the agent dashboard reads
-- pre-aggregated counts instead of scanning raw rows. Scaffold is intentionally
-- left at the raw tables so you build the rollup yourself.
-- ---------------------------------------------------------------------------
