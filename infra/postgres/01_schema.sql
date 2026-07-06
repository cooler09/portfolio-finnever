-- Finnever — Postgres schema (system of record).
-- Runs automatically on first `docker compose up` (fresh volume), and is safe to
-- re-run via `pnpm migrate` (everything is IF NOT EXISTS).
--
-- Modeling note: Property (durable asset) is separate from Listing (the offering).
-- Every ingested row carries provenance so the same listing arriving from multiple
-- feeds can be deduped to a canonical record (Feature 10).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- --- Enums -----------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE property_type AS ENUM
    ('condo','coop','townhouse','single_family','multi_family','land');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE listing_type AS ENUM ('sale','rental');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE listing_status AS ENUM
    ('coming_soon','active','pending','contingent','sold','rented','withdrawn','expired','off_market');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE lead_status AS ENUM ('new','contacted','qualified','closed','lost');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- --- Offices & agents ------------------------------------------------------
CREATE TABLE IF NOT EXISTS offices (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name           TEXT NOT NULL,
  license_number TEXT
);

CREATE TABLE IF NOT EXISTS agents (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  office_id      UUID NOT NULL REFERENCES offices(id),
  full_name      TEXT NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  phone          TEXT,
  license_number TEXT,
  headshot_url   TEXT,
  bio            TEXT
);

-- --- Buildings & properties (physical assets) ------------------------------
CREATE TABLE IF NOT EXISTS buildings (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        TEXT,
  address     TEXT NOT NULL,
  city        TEXT NOT NULL,
  state       CHAR(2) NOT NULL,
  postal_code TEXT NOT NULL,
  geom        geometry(Point, 4326) NOT NULL,
  year_built  INT,
  amenities   TEXT[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS properties (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  building_id   UUID REFERENCES buildings(id),
  unit          TEXT,
  property_type property_type NOT NULL,
  address       TEXT NOT NULL,
  city          TEXT NOT NULL,
  state         CHAR(2) NOT NULL,
  postal_code   TEXT NOT NULL,
  neighborhood  TEXT,
  -- PostGIS point (lng/lat, SRID 4326). Feature 01 queries this column.
  geom          geometry(Point, 4326) NOT NULL,
  beds          INT NOT NULL DEFAULT 0,
  baths         NUMERIC(4,1) NOT NULL DEFAULT 0,
  sqft          INT,
  year_built    INT
);

-- Spatial index — this is what makes bbox / radius / polygon search fast.
CREATE INDEX IF NOT EXISTS properties_geom_gix ON properties USING GIST (geom);
CREATE INDEX IF NOT EXISTS properties_neighborhood_idx ON properties (neighborhood);
CREATE INDEX IF NOT EXISTS properties_address_trgm ON properties USING GIN (address gin_trgm_ops);

-- --- Listings (offerings) --------------------------------------------------
CREATE TABLE IF NOT EXISTS listings (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  property_id    UUID NOT NULL REFERENCES properties(id),
  list_agent_id  UUID NOT NULL REFERENCES agents(id),
  listing_type   listing_type NOT NULL,
  status         listing_status NOT NULL DEFAULT 'active',
  list_price     BIGINT NOT NULL, -- cents
  description    TEXT NOT NULL DEFAULT '',
  listed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at      TIMESTAMPTZ,
  days_on_market INT NOT NULL DEFAULT 0,
  -- Provenance (Feature 10): dedupe the same listing across feeds.
  source_mls     TEXT NOT NULL DEFAULT 'manual',
  source_key     TEXT NOT NULL,
  last_modified  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_mls, source_key)
);

CREATE INDEX IF NOT EXISTS listings_status_idx ON listings (status);
CREATE INDEX IF NOT EXISTS listings_type_price_idx ON listings (listing_type, list_price);
CREATE INDEX IF NOT EXISTS listings_property_idx ON listings (property_id);
CREATE INDEX IF NOT EXISTS listings_listed_at_idx ON listings (listed_at DESC);

-- --- Media -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id  UUID NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'photo',
  url         TEXT NOT NULL,
  caption     TEXT,
  sort_order  INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS media_listing_idx ON media (listing_id, sort_order);

-- --- Price / status history (append-only) ----------------------------------
CREATE TABLE IF NOT EXISTS price_history (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id  UUID NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_type  TEXT NOT NULL, -- 'listed' | 'price_change' | 'status_change'
  old_price   BIGINT,
  new_price   BIGINT,
  old_status  listing_status,
  new_status  listing_status
);
CREATE INDEX IF NOT EXISTS price_history_listing_idx ON price_history (listing_id, at DESC);

-- --- Users & saved searches ------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email             TEXT NOT NULL UNIQUE,
  full_name         TEXT,
  saved_listing_ids UUID[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS saved_searches (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  criteria   JSONB NOT NULL, -- SavedSearchCriteria (see @finnever/types)
  cadence    TEXT NOT NULL DEFAULT 'instant',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- --- Leads (revenue object) ------------------------------------------------
CREATE TABLE IF NOT EXISTS leads (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id        UUID NOT NULL REFERENCES listings(id),
  assigned_agent_id UUID REFERENCES agents(id),
  name              TEXT NOT NULL,
  email             TEXT NOT NULL,
  phone             TEXT,
  message           TEXT,
  intent            TEXT NOT NULL DEFAULT 'question', -- 'tour' | 'question' | 'offer'
  channel           TEXT NOT NULL DEFAULT 'web',
  status            lead_status NOT NULL DEFAULT 'new',
  -- Feature 05 (AI lead triage) populates these:
  score             INT,
  score_reason      TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leads_listing_idx ON leads (listing_id);
CREATE INDEX IF NOT EXISTS leads_agent_idx ON leads (assigned_agent_id, created_at DESC);
